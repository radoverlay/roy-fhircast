/** What either side logs: names, ids and statuses, never message contents. */
export type LogEntry = {
  what: string;
  /** An event name or a request line. */
  name?: string;
  id?: string;
  status?: number;
};
