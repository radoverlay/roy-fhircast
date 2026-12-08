import { base64ToBytes, bytesToBase64 } from "../protocol/base64.ts";
import { REPORT_TEXT_CONTENT_TYPE } from "../protocol/constants.ts";
import type { Attachment } from "./types.ts";

export function encodeReportText(text: string): Attachment {
  return {
    contentType: REPORT_TEXT_CONTENT_TYPE,
    data: bytesToBase64(new TextEncoder().encode(text)),
  };
}

/** The text of the first plain text attachment, or undefined when there is none to read. */
export function decodeReportText(presentedForm: Attachment[] | undefined): string | undefined {
  const form = presentedForm?.find((attachment) => /^text\/plain\b/i.test(attachment.contentType));
  if (!form) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(form.data));
  } catch {
    return undefined;
  }
}
