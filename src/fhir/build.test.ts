import { expect, test } from "vitest";
import { buildCase } from "./build.ts";
import { decodeReportText } from "./text.ts";

const full = buildCase({
  report: { id: "report-1", status: "partial", text: "Kein Erguss.\n" },
  patient: { id: "TEST-0001", name: "Test, Pat", birthDate: "1970-01-01", sex: "female" },
  studies: [
    {
      accession: "ACC-0001",
      studyInstanceUid: "1.2.3.4",
      modalities: ["CT"],
      description: "CT chest",
      procedure: "CT chest without contrast",
      reasonForExam: "Cough",
      orderComments: "Synthetic comment",
      started: "2026-01-15T13:30:00Z",
    },
    { accession: "ACC-0002" },
  ],
  facts: [{ label: "Referring physician", value: "Dr. Example" }],
});

test("patient facts go to their standard places", () => {
  expect(full.patient).toEqual({
    resourceType: "Patient",
    id: "patient-1",
    identifier: [
      {
        type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MR" }] },
        value: "TEST-0001",
      },
    ],
    name: [{ text: "Test, Pat" }],
    birthDate: "1970-01-01",
    gender: "female",
  });
});

test("study facts go to their standard places", () => {
  expect(full.studies).toEqual([
    {
      resourceType: "ImagingStudy",
      id: "study-1",
      identifier: [
        {
          type: {
            coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "ACSN" }],
          },
          value: "ACC-0001",
        },
        { system: "urn:dicom:uid", value: "urn:oid:1.2.3.4" },
      ],
      status: "available",
      subject: { reference: "Patient/patient-1" },
      started: "2026-01-15T13:30:00Z",
      modality: [{ system: "http://dicom.nema.org/resources/ontology/DCM", code: "CT" }],
      description: "CT chest",
      procedureCode: [{ text: "CT chest without contrast" }],
      reasonCode: [{ text: "Cough" }],
      note: [{ text: "Synthetic comment" }],
    },
    {
      resourceType: "ImagingStudy",
      id: "study-2",
      identifier: [
        {
          type: {
            coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "ACSN" }],
          },
          value: "ACC-0002",
        },
      ],
      status: "available",
      subject: { reference: "Patient/patient-1" },
    },
  ]);
});

test("the report references the patient and every study", () => {
  const { presentedForm, ...report } = full.report;
  expect(report).toEqual({
    resourceType: "DiagnosticReport",
    id: "report-1",
    status: "partial",
    code: { coding: [{ system: "http://loinc.org", code: "19005-8" }] },
    subject: { reference: "Patient/patient-1" },
    identifier: [{ value: "report-1" }],
    imagingStudy: [{ reference: "ImagingStudy/study-1" }, { reference: "ImagingStudy/study-2" }],
    extension: [
      {
        url: "https://radoverlay.com/fhir/StructureDefinition/case-fact",
        extension: [
          { url: "label", valueString: "Referring physician" },
          { url: "value", valueString: "Dr. Example" },
        ],
      },
    ],
  });
  expect(decodeReportText(presentedForm)).toBe("Kein Erguss.\n");
});

test("unknown facts leave no empty fields behind", () => {
  const { report, patient } = buildCase({
    report: { id: "report-2" },
    patient: { id: "TEST-0002" },
    studies: [{ accession: "ACC-0003", modalities: [] }],
  });
  expect(report.status).toBe("registered");
  expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  expect(Object.keys(report)).not.toContain("extension");
  expect(Object.keys(report)).not.toContain("presentedForm");
  expect(Object.keys(patient)).toEqual(["resourceType", "id", "identifier"]);
});
