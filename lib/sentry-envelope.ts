/** What the app and the server need to tell Sentry something without its SDK. */

/** Where the events of a DSN go, or null if it cannot be read. */
export const addressOf = (dsn: string) => {
  const [, server, key, project] = /^(https?:\/\/)(\w+)@([\w.:-]+\/\d+)\/?$/.exec(dsn.trim()) ?? [];
  if (!server) return null;
  const [host, id] = project.split("/");
  return `${server}${host}/api/${id}/envelope/?sentry_key=${key}&sentry_version=7`;
};

export const newEventId = () =>
  Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

export const envelopeOf = (report: { event_id: string }) =>
  [{ event_id: report.event_id }, { type: "event" }, report]
    .map((part) => JSON.stringify(part))
    .join("\n");
