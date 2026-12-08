/** The actions Roy offers, each with the `DiagnosticReport.status` that carries it. */
export const ACTION_STATUS = {
  draft: "partial",
  preliminary: "preliminary",
  sign: "final",
  addendum: "amended",
  discard: "cancelled",
} as const;

export type Action = keyof typeof ACTION_STATUS;
export type ActionStatus = (typeof ACTION_STATUS)[Action];

/** A sign, preliminary sign, addendum or discard: every action but a draft. */
export type StatusAction = Exclude<Action, "draft">;

const STATUS_ACTION = new Map<string, Action>([
  ["partial", "draft"],
  ["preliminary", "preliminary"],
  ["final", "sign"],
  ["amended", "addendum"],
  ["appended", "addendum"],
  ["cancelled", "discard"],
]);

export function statusForAction(action: Action): ActionStatus {
  return ACTION_STATUS[action];
}

/** Undefined for a status that carries no action, such as `registered`. */
export function actionForStatus(status: string): Action | undefined {
  return STATUS_ACTION.get(status);
}
