import { expect, test } from "vitest";
import { decodeReportText, encodeReportText } from "./text.ts";

const text = "Befund: unauffällig.\nΔ 3 mm, 胸部, 🫁\n";

test("text is utf-8 base64 in a plain text attachment", () => {
  expect(encodeReportText("Größe")).toEqual({
    contentType: "text/plain; charset=utf-8",
    data: "R3LDtsOfZQ==",
  });
});

test("non-ascii text round trips", () => {
  expect(decodeReportText([encodeReportText(text)])).toBe(text);
  expect(decodeReportText([encodeReportText("")])).toBe("");
});

test("a long text round trips", () => {
  // Longer than the arguments of one call may be, which is where a conversion that spreads the
  // bytes breaks, and no longer, since a busy machine takes seconds over a megabyte.
  const long = text.repeat(5000);
  expect(decodeReportText([encodeReportText(long)])).toBe(long);
});

test("the plain text attachment is picked among others", () => {
  const forms = [{ contentType: "application/pdf", data: "JVBERg==" }, encodeReportText(text)];
  expect(decodeReportText(forms)).toBe(text);
});

test("nothing readable gives undefined", () => {
  expect(decodeReportText(undefined)).toBeUndefined();
  expect(decodeReportText([])).toBeUndefined();
  expect(decodeReportText([{ contentType: "application/pdf", data: "JVBERg==" }])).toBeUndefined();
  expect(decodeReportText([{ contentType: "text/plain", data: "not base64!" }])).toBeUndefined();
  expect(decodeReportText([{ contentType: "text/plain", data: "//8=" }])).toBeUndefined();
});
