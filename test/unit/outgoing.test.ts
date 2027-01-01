import { describe, expect, it } from "vitest";
import { OutgoingSchema, failureOf, recipientsOf, toBuilder } from "../../src/lib/outgoing";

const MINIMAL = { from: "erp@alpha.test", to: "a@example.com", subject: "Hi", text: "Hello" };

function builderOf(input: unknown): EmailMessageBuilder {
	return toBuilder(OutgoingSchema.parse(input));
}

describe("toBuilder", () => {
	it("splits a string that holds a name and an address", () => {
		expect(
			builderOf({
				...MINIMAL,
				to: ["<a@example.com>", String.raw`"B, \"Inc.\"" <b@example.com>`, " c@example.com "],
			}),
		).toMatchObject({
			to: ["a@example.com", { email: "b@example.com", name: 'B, "Inc."' }, "c@example.com"],
		});
	});

	it("renames the REST API's fields for the binding", () => {
		expect(
			builderOf({
				from: { address: "erp@alpha.test", name: "ERP" },
				to: [{ address: "a@example.com", name: "A, Inc." }, { address: "b@example.com" }],
				cc: ["c@example.com"],
				bcc: [{ address: "d@example.com" }],
				reply_to: { address: "reply@example.com" },
				subject: "Invoice",
				text: "text",
				html: "<p>html</p>",
				headers: { References: "<1@alpha.test>" },
				attachments: [
					{
						content: "UERG",
						filename: "a.pdf",
						type: "application/pdf",
						disposition: "attachment",
					},
					{
						content: "UE5H",
						filename: "logo.png",
						type: "image/png",
						disposition: "inline",
						content_id: "logo",
					},
				],
			}),
		).toEqual({
			from: { email: "erp@alpha.test", name: "ERP" },
			to: [{ email: "a@example.com", name: "A, Inc." }, "b@example.com"],
			cc: ["c@example.com"],
			bcc: ["d@example.com"],
			replyTo: "reply@example.com",
			subject: "Invoice",
			text: "text",
			html: "<p>html</p>",
			headers: { References: "<1@alpha.test>" },
			attachments: [
				{ content: "UERG", filename: "a.pdf", type: "application/pdf", disposition: "attachment" },
				{
					content: "UE5H",
					filename: "logo.png",
					type: "image/png",
					disposition: "inline",
					contentId: "logo",
				},
			],
		});
	});

	it("leaves out what the message does not have", () => {
		expect(builderOf(MINIMAL)).toEqual({
			from: "erp@alpha.test",
			to: ["a@example.com"],
			subject: "Hi",
			text: "Hello",
		});
	});

	it("sends an inline part without a content id as an attachment", () => {
		const part = { content: "UE5H", filename: "x.png", type: "image/png", disposition: "inline" };
		expect(builderOf({ ...MINIMAL, attachments: [part] }).attachments).toEqual([
			{ ...part, disposition: "attachment" },
		]);
	});
});

describe("OutgoingSchema", () => {
	it.each([
		["nothing", null],
		["no recipient", { ...MINIMAL, to: [] }],
		["no body", { from: MINIMAL.from, to: MINIMAL.to, subject: "Hi" }],
		["an unknown field", { ...MINIMAL, send_at: "tomorrow" }],
	])("refuses %s", (_name, input) => {
		expect(OutgoingSchema.safeParse(input).success).toBe(false);
	});

	// The sender's domain authorises the send, so it must have exactly one reading.
	it.each(["Name <x@alpha.test>", "x@evil.test@alpha.test", '"x@evil.test"@alpha.test', "x", "@"])(
		"refuses the sender %s",
		(from) => {
			expect(OutgoingSchema.safeParse({ ...MINIMAL, from }).success).toBe(false);
		},
	);

	it("lists every recipient", () => {
		const mail = OutgoingSchema.parse({ ...MINIMAL, cc: "b@example.com", bcc: ["c@example.com"] });
		expect(recipientsOf(mail)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
	});
});

describe("failureOf", () => {
	const coded = (code: string): Error => Object.assign(new Error("why"), { code });

	it.each([
		["E_RATE_LIMIT_EXCEEDED", 429],
		["E_DAILY_LIMIT_EXCEEDED", 429],
		["E_INTERNAL_SERVER_ERROR", 503],
		["E_ACCOUNT_SUSPENDED", 403],
		["E_SENDER_DOMAIN_NOT_AVAILABLE", 422],
		["E_RECIPIENT_SUPPRESSED", 422],
		["E_SOMETHING_NEW", 422],
	])("maps %s to %i", (code, status) => {
		expect(failureOf(coded(code))).toEqual({ status, code, message: "why" });
	});

	it("tells a malformed message from an unreachable service", () => {
		expect(failureOf(new TypeError("bad")).status).toBe(400);
		expect(failureOf(new Error("network lost")).status).toBe(502);
		expect(failureOf("odd")).toEqual({ status: 502, code: "E_UPSTREAM", message: "odd" });
	});
});
