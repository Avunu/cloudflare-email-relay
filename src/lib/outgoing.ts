import { z } from "zod";

// ---------------------------------------------------------------------------
// The body of a send request, and its translation for the `send_email` binding.
//
// On the wire it is the request body of Cloudflare's own Email Sending REST API
// (POST /accounts/{id}/email/sending/send): every integration already builds
// it, and a site can move between the API and the relay without its messages
// changing. The binding wants the same content under other names (email for
// address, camelCase keys), which is all toBuilder() does. Limits and the header
// allow-list are left to Cloudflare: it enforces them, and its error names them.
//
// The schemas are strict, so a field this relay does not know is refused
// rather than silently left out of the mail.
// ---------------------------------------------------------------------------

/**
 * A plain `local@domain`. Deliberately stricter than RFC 5322 (no quoted local part, no second
 * `@`): the sender's domain is what authorises a send, so it must not be open to two readings.
 */
const SENDER_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+$/;

const AddressObject = z.strictObject({
	address: z.string().min(1),
	name: z.string().optional(),
});

/** `Name <local@domain>`, the other string form the REST API takes. */
const NAMED_ADDRESS = /^(?<name>[^<>]*)<(?<address>[^<>]+)>$/;

/** The binding is given names and addresses apart, so a string that holds both is split. */
function parseAddress(value: string): z.output<typeof AddressObject> {
	const match = NAMED_ADDRESS.exec(value.trim())?.groups;
	if (match?.["address"] === undefined) {
		return { address: value.trim() };
	}
	const name = (match["name"] ?? "").trim();
	// A quoted name: drop the quotes and the backslashes that escape within them.
	const unquoted = /^"(?<inner>.*)"$/.exec(name)?.groups?.["inner"]?.replaceAll(/\\(.)/g, "$1");
	return { address: match["address"].trim(), name: unquoted ?? name };
}

const Address = z
	.union([z.string().min(1), AddressObject])
	.transform((value) => (typeof value === "string" ? parseAddress(value) : value));
/** Never split: the sender's address authorises the send, so a string must be nothing else. */
const Sender = z
	.union([z.string(), AddressObject])
	.transform((value) => (typeof value === "string" ? { address: value } : value))
	.refine((from) => SENDER_PATTERN.test(from.address), "is not a plain address");
const AddressList = z
	.union([Address, z.array(Address)])
	.transform((value) => (Array.isArray(value) ? value : [value]))
	.default([]);

const Attachment = z.strictObject({
	/** Base64. */
	content: z.string(),
	filename: z.string().min(1),
	type: z.string().min(1),
	disposition: z.enum(["attachment", "inline"]).default("attachment"),
	content_id: z.string().min(1).optional(),
});

export const OutgoingSchema = z
	.strictObject({
		from: Sender,
		to: AddressList,
		cc: AddressList,
		bcc: AddressList,
		reply_to: Address.optional(),
		subject: z.string(),
		text: z.string().optional(),
		html: z.string().optional(),
		headers: z.record(z.string(), z.string()).optional(),
		attachments: z.array(Attachment).optional(),
	})
	.refine((mail) => mail.to.length + mail.cc.length + mail.bcc.length > 0, "has no recipient")
	.refine((mail) => mail.text !== undefined || mail.html !== undefined, "has no text or html");

export type Outgoing = z.output<typeof OutgoingSchema>;
type OutgoingAddress = Outgoing["from"];

/** The binding's address object requires a name, so an address without one goes as a string. */
function toAddress({ address, name }: OutgoingAddress): string | EmailAddress {
	return name === undefined || name === "" ? address : { email: address, name };
}

function toAttachment(part: z.output<typeof Attachment>): EmailAttachment {
	const { content, filename, type } = part;
	// An inline part nothing can reference is an attachment: the binding has no third kind.
	return part.disposition === "inline" && part.content_id !== undefined
		? { disposition: "inline", contentId: part.content_id, content, filename, type }
		: { disposition: "attachment", content, filename, type };
}

/** Every address the message goes to, in to/cc/bcc order. */
export function recipientsOf(mail: Outgoing): string[] {
	return [...mail.to, ...mail.cc, ...mail.bcc].map((entry) => entry.address);
}

export function toBuilder(mail: Outgoing): EmailMessageBuilder {
	return {
		from: toAddress(mail.from),
		to: mail.to.map((entry) => toAddress(entry)),
		...(mail.cc.length > 0 ? { cc: mail.cc.map((entry) => toAddress(entry)) } : {}),
		...(mail.bcc.length > 0 ? { bcc: mail.bcc.map((entry) => toAddress(entry)) } : {}),
		...(mail.reply_to === undefined ? {} : { replyTo: toAddress(mail.reply_to) }),
		subject: mail.subject,
		...(mail.text === undefined ? {} : { text: mail.text }),
		...(mail.html === undefined ? {} : { html: mail.html }),
		...(mail.headers === undefined ? {} : { headers: mail.headers }),
		...(mail.attachments === undefined
			? {}
			: { attachments: mail.attachments.map((part) => toAttachment(part)) }),
	};
}

/**
 * The HTTP status for an error `send()` threw, by its `code`. The ERPs read it the way they read
 * Cloudflare's API: 429 and 5xx are retried, 403 stops the whole batch (so it is kept for what is
 * wrong with the account, never with one message), any other 4xx fails that message.
 */
const STATUS_BY_CODE: ReadonlyMap<string, number> = new Map([
	["E_ACCOUNT_SUSPENDED", 403],
	["E_RATE_LIMIT_EXCEEDED", 429],
	["E_DAILY_LIMIT_EXCEEDED", 429],
	["E_INTERNAL_SERVER_ERROR", 503],
	["E_EMAIL_SENDING_NOT_READY", 503],
	["E_CONTENT_TOO_LARGE", 413],
]);

export interface SendFailure {
	status: number;
	code: string;
	message: string;
}

export function failureOf(error: unknown): SendFailure {
	const message = error instanceof Error ? error.message : String(error);
	const code = error instanceof Error && "code" in error ? error.code : undefined;
	if (typeof code === "string" && code.startsWith("E_")) {
		return { status: STATUS_BY_CODE.get(code) ?? 422, code, message };
	}
	// The binding throws a bare TypeError for an argument it cannot read; anything else without a
	// code is a failure to reach Email Service.
	return error instanceof TypeError
		? { status: 400, code: "E_VALIDATION_ERROR", message }
		: { status: 502, code: "E_UPSTREAM", message };
}
