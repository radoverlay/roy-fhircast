import {
  CASE_FACT_EXTENSION_URL,
  DICOM_MODALITY_SYSTEM,
  DICOM_UID_SYSTEM,
  IDENTIFIER_TYPE_SYSTEM,
  REPORT_CODE,
} from "../protocol/constants.ts";
import { encodeReportText } from "./text.ts";
import type {
  DiagnosticReport,
  Extension,
  Identifier,
  ImagingStudy,
  Patient,
  Reference,
  ReportStatus,
  Resource,
} from "./types.ts";

export type PatientFacts = {
  /** The medical record number. */
  id: string;
  name?: string;
  /** `YYYY-MM-DD`. */
  birthDate?: string;
  sex?: Patient["gender"];
};

export type StudyFacts = {
  accession: string;
  studyInstanceUid?: string;
  /** DICOM modality codes, such as `CT`. */
  modalities?: string[];
  description?: string;
  procedure?: string;
  reasonForExam?: string;
  orderComments?: string;
  /** When the study began, as a FHIR `dateTime`, such as `2026-01-15T09:30:00+01:00`. Include the time and its zone when known. */
  started?: string;
};

export type ReportFacts = {
  /** A valid FHIR id: 1 to 64 letters, digits, hyphens and dots. */
  id: string;
  /** The stored status. Defaults to `registered`. */
  status?: ReportStatus;
  /** The existing report text, if there is any. */
  text?: string;
};

/** A fact with no standard place, shown to the radiologist under its label. */
export type CaseFact = { label: string; value: string };

export type Case = {
  report: ReportFacts;
  patient: PatientFacts;
  studies: StudyFacts[];
  facts?: CaseFact[];
};

export type CaseResources = {
  report: DiagnosticReport;
  patient: Patient;
  studies: ImagingStudy[];
};

// Resource ids other than the report's are local to the report's context.
const PATIENT_ID = "patient-1";

function referenceTo({ resourceType, id }: Resource): Reference {
  return { reference: `${resourceType}/${id}` };
}

function typedIdentifier(code: string, value: string): Identifier {
  return { type: { coding: [{ system: IDENTIFIER_TYPE_SYSTEM, code }] }, value };
}

function buildPatient(facts: PatientFacts): Patient {
  return {
    resourceType: "Patient",
    id: PATIENT_ID,
    identifier: [typedIdentifier("MR", facts.id)],
    ...(facts.name && { name: [{ text: facts.name }] }),
    ...(facts.birthDate && { birthDate: facts.birthDate }),
    ...(facts.sex && { gender: facts.sex }),
  };
}

function buildImagingStudies(studies: StudyFacts[], patient: Patient): ImagingStudy[] {
  return studies.map((facts, index) => ({
    resourceType: "ImagingStudy",
    id: `study-${index + 1}`,
    identifier: [
      typedIdentifier("ACSN", facts.accession),
      ...(facts.studyInstanceUid
        ? [{ system: DICOM_UID_SYSTEM, value: `urn:oid:${facts.studyInstanceUid}` }]
        : []),
    ],
    status: "available",
    subject: referenceTo(patient),
    ...(facts.started && { started: facts.started }),
    ...(facts.modalities?.length && {
      modality: facts.modalities.map((code) => ({ system: DICOM_MODALITY_SYSTEM, code })),
    }),
    ...(facts.description && { description: facts.description }),
    ...(facts.procedure && { procedureCode: [{ text: facts.procedure }] }),
    ...(facts.reasonForExam && { reasonCode: [{ text: facts.reasonForExam }] }),
    ...(facts.orderComments && { note: [{ text: facts.orderComments }] }),
  }));
}

function caseFactExtension({ label, value }: CaseFact): Extension {
  return {
    url: CASE_FACT_EXTENSION_URL,
    extension: [
      { url: "label", valueString: label },
      { url: "value", valueString: value },
    ],
  };
}

/** The fields every report on the wire carries, in an open, a close or an update. */
export function reportCore(id: string, status: ReportStatus, patient: Reference) {
  return {
    resourceType: "DiagnosticReport",
    id,
    status,
    code: { coding: [REPORT_CODE] },
    subject: patient,
  } satisfies DiagnosticReport;
}

function buildDiagnosticReport(
  facts: ReportFacts,
  patient: Patient,
  studies: ImagingStudy[],
  caseFacts: CaseFact[] = [],
): DiagnosticReport {
  return {
    ...reportCore(facts.id, facts.status ?? "registered", referenceTo(patient)),
    identifier: [{ value: facts.id }],
    imagingStudy: studies.map(referenceTo),
    ...(caseFacts.length && { extension: caseFacts.map(caseFactExtension) }),
    ...(facts.text !== undefined && { presentedForm: [encodeReportText(facts.text)] }),
  };
}

export function buildCase({ report, patient: patientFacts, studies, facts }: Case): CaseResources {
  const patient = buildPatient(patientFacts);
  const imagingStudies = buildImagingStudies(studies, patient);
  return {
    report: buildDiagnosticReport(report, patient, imagingStudies, facts),
    patient,
    studies: imagingStudies,
  };
}
