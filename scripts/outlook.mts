type CalendarId = string | null;

export async function readOutlookEvents(
  calendarIds: CalendarId[],
  fetchView: (id: CalendarId) => Promise<string>,
  onFailure: (id: CalendarId, message: string) => void,
) {
  const events: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let readAny = false;
  let firstError: string | undefined;
  for (const id of calendarIds) {
    try {
      const view = JSON.parse(await fetchView(id));
      if (!Array.isArray(view?.value)) throw new Error("Microsoft Graph returned no event list");
      for (const event of view.value) {
        if (event.id && seen.has(event.id)) continue;
        if (event.id) seen.add(event.id);
        events.push(event);
      }
      // An empty event list still confirms that we read this calendar.
      readAny = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      firstError ??= message;
      onFailure(id, message);
    }
  }
  if (!readAny) throw new Error(`Outlook could not be read: ${firstError ?? "No calendars configured"}`);
  return events;
}
