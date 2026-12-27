/**
 * Scoring opens when the event starts: its `day_number` (1 = first day of the
 * camporee) at `starts_at`, in the camporee time zone. An event without a time
 * opens with its day. An organizer who moves the event to `en_curso` opens it
 * earlier; a `realizado` event stays open.
 */
export type ScoringOpeningEvent = {
  day_number?: number | null;
  starts_at?: string | null;
  status?: string | null;
  local_camporee?: CamporeeCalendar | null;
  union_camporee?: CamporeeCalendar | null;
};

type CamporeeCalendar = { start_date?: Date; timezone?: string | null };

const STARTED_STATUSES = new Set(['en_curso', 'realizado']);
const DEFAULT_TIMEZONE = 'America/Mexico_City';

/** Wall clock of `instant` in `timeZone`, expressed as if it were UTC. */
function wallClockAsUtc(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant));
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    read('hour'),
    read('minute'),
    read('second'),
  );
}

/** Instant at which `timeZone` clocks show the given wall time. */
function zonedInstant(wallTimeAsUtc: number, timeZone: string): Date {
  const offsetAt = (instant: number) =>
    wallClockAsUtc(instant, timeZone) - instant;
  // The second pass settles wall times next to a daylight-saving change.
  const guess = wallTimeAsUtc - offsetAt(wallTimeAsUtc);
  return new Date(wallTimeAsUtc - offsetAt(guess));
}

/** When scoring will open, or `null` if it is already open at `now`. */
export function pendingScoringOpening(
  event: ScoringOpeningEvent,
  now: Date,
): Date | null {
  if (event.status && STARTED_STATUSES.has(event.status)) return null;

  const camporee = event.local_camporee ?? event.union_camporee;
  if (!camporee?.start_date) return null;

  const [hours, minutes] = (event.starts_at ?? '00:00').split(':').map(Number);
  // `start_date` is a date-only column: midnight UTC of the calendar day.
  const wallTime = Date.UTC(
    camporee.start_date.getUTCFullYear(),
    camporee.start_date.getUTCMonth(),
    camporee.start_date.getUTCDate() + (event.day_number ?? 1) - 1,
    hours,
    minutes,
  );
  const opensAt = zonedInstant(wallTime, camporee.timezone || DEFAULT_TIMEZONE);
  return opensAt > now ? opensAt : null;
}
