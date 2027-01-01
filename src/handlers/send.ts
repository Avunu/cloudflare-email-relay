import type { RelayEnv } from "../env";
import { inboxQueueFor } from "../inbox-do";
import { json, notFound } from "../lib/http";
import { OutgoingSchema, failureOf, recipientsOf, toBuilder } from "../lib/outgoing";
import { signSend, unixSeconds } from "../lib/sign";
import { concatBytes, logEvent, timingSafeEqual } from "../lib/util";
import { SLUG_PATTERN } from "../tenant-schema";
import type { Tenant } from "../tenant-schema";
import { TenantConfigError } from "../tenants";
import type { TenantRegistry } from "../tenants";

/** `/send/<slug>` and `/send/<slug>/verify`. */
const SEND_ROUTE = /^\/send\/([^/]+)(\/verify)?$/;

/** What both ERP integrations cap a request at, and small enough to hold a few times in memory. */
export const MAX_SEND_BYTES = 5 * 1024 * 1024;

/** Seconds a signed request stays valid on either side of the clock; the ERPs use the same window. */
const TOLERANCE_SECONDS = 300;

/** The id the ERP gives a message and repeats when it retries the request. */
const ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const TIMESTAMP_PATTERN = /^\d{1,12}$/;

export function isSendPath(pathname: string): boolean {
	return pathname.startsWith("/send/");
}

/** Cloudflare's own API envelope, so one client reads both. */
function failure(
	status: number,
	code: string,
	message: string,
	headers: Record<string, string> = {},
): Response {
	return Response.json(
		{ success: false, errors: [{ code, message }], messages: [], result: null },
		{ status, headers },
	);
}

function success(result: Record<string, unknown>): Response {
	return json({ success: true, errors: [], messages: [], result });
}

/** One answer for an unknown tenant, a broken secret and a bad signature: a probe learns nothing. */
function unauthorized(): Response {
	return failure(401, "E_UNAUTHORIZED", "unknown tenant or bad signature");
}

/** The body, or null as soon as it is known to be over the limit. */
async function readBody(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
	if (Number(request.headers.get("Content-Length") ?? 0) > MAX_SEND_BYTES) {
		return null;
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (request.body !== null) {
		for await (const chunk of request.body as ReadableStream<Uint8Array>) {
			size += chunk.byteLength;
			if (size > MAX_SEND_BYTES) {
				return null;
			}
			chunks.push(chunk);
		}
	}
	return concatBytes(...(chunks as Uint8Array<ArrayBuffer>[]));
}

/** The tenant's HMAC key, or null (logged) when its secret is missing or malformed. */
function secretOf(registry: TenantRegistry, slug: string, env: RelayEnv): string | null {
	try {
		return registry.resolve(slug, env).webhookSecret;
	} catch (error) {
		if (error instanceof TenantConfigError) {
			logEvent("error", "tenant_config_error", { tenant: slug, message: error.message });
			return null;
		}
		throw error;
	}
}

function sendingDomains(tenant: Tenant): string[] {
	return [...tenant.domains, ...tenant.sendDomains];
}

function parseJson(body: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body));
	} catch {
		return null;
	}
}

/**
 * Outbound mail: a tenant's ERP posts a message, signed with the same secret the relay signs its
 * deliveries with, and the relay sends it through the `send_email` binding. No Cloudflare API token
 * exists anywhere in the path.
 *
 * - `POST /send/:slug` — send one message. The body is Cloudflare's REST request body and so is the
 *   answer's shape; the id in X-Email-Relay-Id makes a repeated request a no-op.
 * - `POST /send/:slug/verify` — the same authentication with an empty body, sending nothing: the
 *   ERP's "test connection".
 *
 * A tenant may only send from the domains routed to it, by the rule inbound mail is routed with,
 * and from its `sendDomains`. A shared account can send from every client's domain; this check is
 * what stops one client from sending as another.
 */
export async function handleSend(
	request: Request,
	env: RelayEnv,
	registry: TenantRegistry,
): Promise<Response> {
	const match = SEND_ROUTE.exec(new URL(request.url).pathname);
	const slug = match?.[1];
	if (slug === undefined || request.method !== "POST") {
		return notFound();
	}
	const id = request.headers.get("X-Email-Relay-Id") ?? "";
	const timestamp = request.headers.get("X-Email-Relay-Timestamp") ?? "";
	const signature = request.headers.get("X-Email-Relay-Signature") ?? "";
	const tenant = SLUG_PATTERN.test(slug) ? registry.get(slug) : null;
	if (
		tenant === null ||
		!ID_PATTERN.test(id) ||
		!TIMESTAMP_PATTERN.test(timestamp) ||
		Math.abs(unixSeconds() - Number(timestamp)) > TOLERANCE_SECONDS
	) {
		return unauthorized();
	}
	const secret = secretOf(registry, slug, env);
	if (secret === null) {
		return unauthorized();
	}
	const body = await readBody(request);
	if (body === null) {
		return failure(413, "E_CONTENT_TOO_LARGE", `the request is over ${MAX_SEND_BYTES} bytes`);
	}
	if (!timingSafeEqual(signature, await signSend(secret, timestamp, id, body))) {
		logEvent("warn", "send_unauthorized", { tenant: slug, id });
		return unauthorized();
	}

	if (!tenant.enabled) {
		return failure(403, "E_TENANT_DISABLED", "this tenant is disabled on the relay");
	}
	if (env.EMAIL === undefined) {
		return failure(403, "E_SENDING_DISABLED", "this relay has no send_email binding");
	}
	if (match?.[2] !== undefined) {
		return success({ tenant: slug, domains: sendingDomains(tenant) });
	}

	const parsed = OutgoingSchema.safeParse(parseJson(body));
	if (!parsed.success) {
		const detail = parsed.error.issues
			.map((issue) => `${issue.path.join(".") || "message"}: ${issue.message}`)
			.join("; ");
		return failure(400, "E_VALIDATION_ERROR", detail);
	}
	const mail = parsed.data;
	const from = mail.from.address;
	if (!registry.maySend(tenant, from)) {
		logEvent("warn", "send_foreign_sender", { tenant: slug, id, from });
		return failure(
			422,
			"E_SENDER_NOT_ALLOWED",
			`${from} is not on a domain of this tenant (${sendingDomains(tenant).join(", ")})`,
		);
	}

	const queue = inboxQueueFor(env, slug);
	const recipients = recipientsOf(mail);
	const accepted = (messageId: string): Response =>
		// The binding reports no per-recipient outcome, only that Email Service took the message.
		success({
			message_id: messageId,
			delivered: [],
			queued: recipients,
			permanent_bounces: [],
			suppressed_recipients: [],
		});
	const claim = await queue.beginSend(slug, id);
	if (claim.state === "sent") {
		logEvent("info", "send_duplicate", { tenant: slug, id, messageId: claim.messageId });
		return accepted(claim.messageId);
	}
	if (claim.state === "in_progress") {
		return failure(503, "E_IN_PROGRESS", "an earlier request with this id has not finished", {
			"Retry-After": "5",
		});
	}
	if (claim.state === "foreign_tenant") {
		throw new RangeError(`queue instance for "${slug}" belongs to another tenant`);
	}

	let messageId: string;
	try {
		({ messageId } = await env.EMAIL.send(toBuilder(mail)));
	} catch (error) {
		await queue.endSend(id, null);
		const { status, code, message } = failureOf(error);
		logEvent(status >= 500 ? "error" : "warn", "send_failed", {
			tenant: slug,
			id,
			from,
			recipients: recipients.length,
			status,
			code,
			message,
		});
		return failure(status, code, message);
	}
	try {
		await queue.endSend(id, messageId);
	} catch (error) {
		// The mail is out: answering with an error here would only make the ERP report a failure.
		logEvent("error", "send_record_failed", {
			tenant: slug,
			id,
			message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
		});
	}
	logEvent("info", "email_sent", {
		tenant: slug,
		id,
		from,
		recipients: recipients.length,
		messageId,
		size: body.byteLength,
	});
	return accepted(messageId);
}
