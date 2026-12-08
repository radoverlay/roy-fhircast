// A hand-written subset of FHIR R4, with only the fields this link uses.

export type Resource = { resourceType: string; id?: string };

export type Reference = { reference: string };

export type Coding = { system?: string; code: string; display?: string };

export type CodeableConcept = { coding?: Coding[]; text?: string };

export type Identifier = { type?: CodeableConcept; system?: string; value: string };

export type Extension = { url: string; valueString?: string; extension?: Extension[] };

export type Attachment = { contentType: string; data: string };

export type Patient = {
  resourceType: "Patient";
  id: string;
  identifier: Identifier[];
  name?: { text: string }[];
  birthDate?: string;
  gender?: "male" | "female" | "other" | "unknown";
};

export type ImagingStudy = {
  resourceType: "ImagingStudy";
  id: string;
  identifier: Identifier[];
  status: "registered" | "available" | "cancelled" | "entered-in-error" | "unknown";
  subject: Reference;
  started?: string;
  modality?: Coding[];
  description?: string;
  procedureCode?: CodeableConcept[];
  reasonCode?: CodeableConcept[];
  note?: { text: string }[];
};

export type ReportStatus =
  | "registered"
  | "partial"
  | "preliminary"
  | "final"
  | "amended"
  | "corrected"
  | "appended"
  | "cancelled"
  | "entered-in-error"
  | "unknown";

export type DiagnosticReport = {
  resourceType: "DiagnosticReport";
  id: string;
  status: ReportStatus;
  code: CodeableConcept;
  subject: Reference;
  identifier?: Identifier[];
  imagingStudy?: Reference[];
  extension?: Extension[];
  presentedForm?: Attachment[];
};

export type BundleEntry<R extends Resource = Resource> = {
  request?: { method: "PUT" | "POST" | "DELETE"; url: string };
  resource?: R;
};

export type Bundle<R extends Resource = Resource> = {
  resourceType: "Bundle";
  id?: string;
  type: "transaction" | "collection";
  entry?: BundleEntry<R>[];
};

export type OperationOutcome = {
  resourceType: "OperationOutcome";
  issue: {
    severity: "fatal" | "error" | "warning" | "information";
    code: string;
    diagnostics?: string;
    details?: CodeableConcept;
  }[];
};
