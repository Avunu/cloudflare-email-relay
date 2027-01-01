import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { RelayEnv } from "../../src/env";
import { MAX_SEND_BYTES } from "../../src/handlers/send";
import { signBody, signSend, unixSeconds } from "../../src/lib/sign";
import { queue } from "./helpers";
import { ALPHA_SECRET, BETA_SECRET, SITE_SECRET } from "./outbound";
import worker from "./worker";

const MAIL = {
	from: { address: "erp@alpha.test", name: "Alpha" },
	to: [{ address: "alice@example.com", name: "Alice" }],
	subject: "Hello",
	html: "<p>Hello</p>",
};

interface Answer {
	success: boolean;
	errors: { code: string; message: string }[];
	result: Record<string, unknown> | null;
}

/** Stands in for the send_email binding: records what it is given, fails on demand. */
class FakeEmail implements SendEmail {
	readonly sent: EmailMessageBuilder[] = [];
	failure: Error | null = null;
	/** When set, send() waits for it: a send still in flight. */
	gate: Promise<unknown> | null = null;

	async send(message: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> {
		await this.gate;
		if (this.failure !== null) {
			throw this.failure;
		}
		this.sent.push(message as EmailMessageBuilder);
		return { messageId: `<cf-${this.sent.length}@alpha.test>` };
	}
}

let email = new FakeEmail();

interface SendOptions {
	slug?: string;
	secret?: string;
	id?: string;
	timestamp?: string;
	signature?: string;
	path?: string;
	/** Bindings to replace; `EMAIL: undefined` is a relay that only receives. */
	override?: { EMAIL?: SendEmail | undefined };
}

async function send(mail: unknown, options: SendOptions = {}): Promise<Response> {
	const handler = worker.fetch;
	if (handler === undefined) {
		throw new Error("the worker exports no fetch handler");
	}
	const body = new TextEncoder().encode(typeof mail === "string" ? mail : JSON.stringify(mail));
	const id = options.id ?? crypto.randomUUID();
	const timestamp = options.timestamp ?? String(unixSeconds());
	const signature =
		options.signature ?? (await signSend(options.secret ?? ALPHA_SECRET, timestamp, id, body));
	const request = new Request(
		`https://relay.test/send/${options.slug ?? "alpha"}${options.path ?? ""}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Email-Relay-Id": id,
				"X-Email-Relay-Timestamp": timestamp,
				"X-Email-Relay-Signature": signature,
			},
			body,
		},
	) as Request<unknown, IncomingRequestCfProperties>;
	const bindings = { ...env, EMAIL: email, ...options.override } as RelayEnv;
	return handler(request, bindings, createExecutionContext());
}

async function codeOf(response: Response): Promise<string | undefined> {
	const answer = (await response.json()) as Answer;
	expect(answer.success).toBe(false);
	return answer.errors[0]?.code;
}

beforeEach(async () => {
	email = new FakeEmail();
	for (const slug of ["alpha", "beta"]) {
		await runInDurableObject(queue(slug), (_instance, state) => {
			state.storage.sql.exec("DELETE FROM sends");
		});
	}
});

describe("POST /send/:slug", () => {
	it("sends a signed message and answers in the REST API's shape", async () => {
		const response = await send(MAIL);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			success: true,
			errors: [],
			messages: [],
			result: {
				message_id: "<cf-1@alpha.test>",
				delivered: [],
				queued: ["alice@example.com"],
				permanent_bounces: [],
				suppressed_recipients: [],
			},
		});
		expect(email.sent).toEqual([
			{
				from: { email: "erp@alpha.test", name: "Alpha" },
				to: [{ email: "alice@example.com", name: "Alice" }],
				subject: "Hello",
				html: "<p>Hello</p>",
			},
		]);
	});

	it("works with the runtime's own binding", async () => {
		const response = await send(MAIL, { override: { EMAIL: env.EMAIL } });
		expect(response.status).toBe(200);
	});

	it("sends a repeated request once", async () => {
		const id = crypto.randomUUID();
		const first = (await (await send(MAIL, { id })).json()) as Answer;
		const second = (await (await send(MAIL, { id })).json()) as Answer;
		expect(second).toEqual(first);
		expect(email.sent).toHaveLength(1);
	});

	it("holds off a repeat while the first is still sending", async () => {
		const id = crypto.randomUUID();
		let release: (value: unknown) => void = () => {
			throw new Error("the gate was never set up");
		};
		email.gate = new Promise((resolve) => {
			release = resolve;
		});
		const first = send(MAIL, { id });
		// The claim is made before the binding is called; wait until it is there.
		await expect
			.poll(() =>
				runInDurableObject(
					queue(),
					(_instance, state) =>
						state.storage.sql.exec("SELECT id FROM sends WHERE id = ?", id).toArray().length,
				),
			)
			.toBe(1);
		const second = await send(MAIL, { id });
		expect(second.status).toBe(503);
		expect(second.headers.get("Retry-After")).toBe("5");
		expect(await codeOf(second)).toBe("E_IN_PROGRESS");
		release(null);
		expect((await first).status).toBe(200);
		expect(email.sent).toHaveLength(1);
	});

	it("lets a failed send be retried under the same id", async () => {
		const id = crypto.randomUUID();
		email.failure = Object.assign(new Error("slow down"), { code: "E_RATE_LIMIT_EXCEEDED" });
		const failed = await send(MAIL, { id });
		expect(failed.status).toBe(429);
		expect(await codeOf(failed)).toBe("E_RATE_LIMIT_EXCEEDED");
		email.failure = null;
		expect((await send(MAIL, { id })).status).toBe(200);
		expect(email.sent).toHaveLength(1);
	});

	it("refuses a sender outside the tenant's domains", async () => {
		for (const from of ["erp@beta.test", "erp@elsewhere.test", "erp@alpha.test.evil.test"]) {
			const response = await send({ ...MAIL, from });
			expect(response.status, from).toBe(422);
			expect(await codeOf(response)).toBe("E_SENDER_NOT_ALLOWED");
		}
		expect((await send({ ...MAIL, from: "erp@mail.alpha.test" })).status).toBe(200);
		expect(email.sent).toHaveLength(1);
	});

	it("lets a send-only tenant send from its sendDomains and nowhere else", async () => {
		const site: SendOptions = { slug: "site", secret: SITE_SECRET };
		for (const from of ["web@alpha.test", "web@www.site.test"]) {
			expect((await send({ ...MAIL, from }, site)).status, from).toBe(200);
		}
		for (const from of ["web@mail.alpha.test", "web@site.test", "web@beta.test"]) {
			const response = await send({ ...MAIL, from }, site);
			expect(response.status, from).toBe(422);
			expect(await codeOf(response)).toBe("E_SENDER_NOT_ALLOWED");
		}
		const verified = await send("", { ...site, path: "/verify" });
		expect(((await verified.json()) as Answer).result).toEqual({
			tenant: "site",
			domains: ["alpha.test", "*.site.test"],
		});
	});

	it("refuses a message it cannot read", async () => {
		for (const mail of ["", "{not json", { ...MAIL, to: [] }]) {
			const response = await send(mail);
			expect(response.status).toBe(400);
			expect(await codeOf(response)).toBe("E_VALIDATION_ERROR");
		}
		expect(email.sent).toEqual([]);
	});

	it("refuses a body over the limit", async () => {
		const response = await send("x".repeat(MAX_SEND_BYTES + 1));
		expect(response.status).toBe(413);
	});

	it("gives every authentication failure the same answer", async () => {
		const body = JSON.stringify(MAIL);
		const now = unixSeconds();
		const delivery = await signBody(ALPHA_SECRET, now, new TextEncoder().encode(body));
		const attempts: SendOptions[] = [
			{ secret: "not-the-right-secret" },
			// Another tenant's own, valid secret.
			{ secret: BETA_SECRET },
			{ signature: "" },
			// A signature made for the other direction.
			{ timestamp: String(now), signature: delivery },
			{ timestamp: String(now - 301) },
			{ timestamp: String(now + 302) },
			{ timestamp: "soon" },
			{ id: "short" },
			{ slug: "nobody" },
			{ slug: "Not%20a%20slug" },
			// Its TENANT_DELTA secret is malformed.
			{ slug: "delta" },
		];
		const answers = new Set<string>();
		for (const options of attempts) {
			const response = await send(body, options);
			expect(response.status, JSON.stringify(options)).toBe(401);
			answers.add(await response.text());
		}
		expect(answers.size).toBe(1);
		expect(email.sent).toEqual([]);
	});

	it("does not let an id be swapped under a signature", async () => {
		const timestamp = String(unixSeconds());
		const body = JSON.stringify(MAIL);
		const signature = await signSend(
			ALPHA_SECRET,
			timestamp,
			crypto.randomUUID(),
			new TextEncoder().encode(body),
		);
		expect((await send(body, { timestamp, signature })).status).toBe(401);
	});

	it("refuses a disabled tenant and a relay without the binding", async () => {
		const disabled = await send({ ...MAIL, from: "erp@gamma.test" }, { slug: "gamma" });
		expect(disabled.status).toBe(403);
		expect(await codeOf(disabled)).toBe("E_TENANT_DISABLED");
		const unbound = await send(MAIL, { override: { EMAIL: undefined } });
		expect(unbound.status).toBe(403);
		expect(await codeOf(unbound)).toBe("E_SENDING_DISABLED");
	});

	it("only answers POST", async () => {
		expect((await exports.default.fetch("https://relay.test/send/alpha")).status).toBe(404);
	});
});

describe("POST /send/:slug/verify", () => {
	it("checks the secret without sending", async () => {
		const response = await send("", { path: "/verify" });
		expect(response.status).toBe(200);
		expect(((await response.json()) as Answer).result).toEqual({
			tenant: "alpha",
			domains: ["alpha.test", "*.alpha.test"],
		});
		expect((await send("", { path: "/verify", secret: BETA_SECRET })).status).toBe(401);
		expect(email.sent).toEqual([]);
	});
});

describe("the record of recent sends", () => {
	it("forgets ids long past the signature window", async () => {
		const id = crypto.randomUUID();
		await send(MAIL, { id });
		await runInDurableObject(queue(), (_instance, state) => {
			state.storage.sql.exec("UPDATE sends SET started_at = started_at - 3700000");
		});
		await send(MAIL);
		const ids = await runInDurableObject(queue(), (_instance, state) =>
			state.storage.sql.exec<{ id: string }>("SELECT id FROM sends").toArray(),
		);
		expect(ids).toHaveLength(1);
		expect(ids[0]?.id).not.toBe(id);
	});
});
