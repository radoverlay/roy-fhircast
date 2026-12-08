export const HUB_ORIGIN = "http://127.0.0.1:44769";
export const HUB_URL = `${HUB_ORIGIN}/hub`;
export const PROTOCOL_VERSION = 0;

export const PATHS = {
  pair: "/pair",
  session: "/session",
  sessionConfirm: "/session/confirm",
  configuration: "/hub/.well-known/fhircast-configuration",
} as const;

export const EVENTS = {
  open: "DiagnosticReport-open",
  update: "DiagnosticReport-update",
  close: "DiagnosticReport-close",
  syncError: "syncerror",
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

export const ANSWER_TIMEOUT_MS = 10_000;

export const CASE_FACT_EXTENSION_URL = "https://radoverlay.com/fhir/StructureDefinition/case-fact";

/** On the report of a close: the id of the status event that the close completes. */
export const STATUS_EVENT_EXTENSION_URL =
  "https://radoverlay.com/fhir/StructureDefinition/status-event";

export const REPORT_CODE = { system: "http://loinc.org", code: "19005-8" } as const;

export const REPORT_TEXT_CONTENT_TYPE = "text/plain; charset=utf-8";

export const IDENTIFIER_TYPE_SYSTEM = "http://terminology.hl7.org/CodeSystem/v2-0203";
export const DICOM_UID_SYSTEM = "urn:dicom:uid";
export const DICOM_MODALITY_SYSTEM = "http://dicom.nema.org/resources/ontology/DCM";

export const SYNC_ERROR_SYSTEMS = {
  eventId: "https://fhircast.hl7.org/events/syncerror/eventid",
  eventName: "https://fhircast.hl7.org/events/syncerror/eventname",
  subscriber: "https://fhircast.hl7.org/events/syncerror/subscriber",
} as const;
