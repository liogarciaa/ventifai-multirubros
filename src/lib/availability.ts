/** A business opening interval, expressed in local 24-hour time. */
export type BusinessHoursRange = {
  desde: string;
  hasta: string;
};

/** A booking that may prevent another appointment from using the same time. */
export type AvailabilityAppointment = {
  starts_at: Date | string;
  ends_at: Date | string;
  status: string;
  expires_at?: Date | string | null;
};

/** A business-wide block has no professional_id; otherwise it is professional-specific. */
export type AvailabilityBlock = {
  starts_at: Date | string;
  ends_at: Date | string;
  tenant_id?: string;
  professional_id?: string | null;
};

export type AvailabilityOptions = {
  /** Local calendar date in YYYY-MM-DD format. */
  date: string;
  ranges: readonly BusinessHoursRange[];
  durationMinutes: number;
  appointments?: readonly AvailabilityAppointment[];
  blockedTimes?: readonly AvailabilityBlock[];
  /** Current instant, injected so availability calculations stay deterministic. */
  now: Date;
  /** Minimum notice required before a booking, in minutes. Defaults to 30. */
  minimumAdvanceMinutes?: number;
  /** Spacing between generated choices, in minutes. Defaults to 15. */
  slotIntervalMinutes?: number;
  /** IANA time zone used to interpret date and business hours. */
  timeZone?: string;
  tenantId?: string;
  professionalId?: string;
};

const DEFAULT_TIME_ZONE = "America/Argentina/Buenos_Aires";
const ACTIVE_CONFIRMATION_STATUSES = new Set(["confirmado", "confirmada"]);

type ParsedRange = {
  startMinute: number;
  endMinute: number;
  start: number;
  end: number;
};

type ParsedOptions = {
  date: string;
  ranges: ParsedRange[];
  durationMs: number;
  appointments: readonly AvailabilityAppointment[];
  blockedTimes: readonly AvailabilityBlock[];
  now: number;
  minimumAdvanceMs: number;
  timeZone: string;
  tenantId?: string;
  professionalId?: string;
};

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer.`);
  }
}

function parseInstant(value: Date | string, label: string): number {
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new RangeError(`${label} must be a valid date.`);
  }
  return timestamp;
}

function parseDate(date: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    throw new RangeError("date must use YYYY-MM-DD format.");
  }
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(0, 0, 0, 0);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError("date is not a valid calendar date.");
  }
  return { year, month, day };
}

function parseClockTime(value: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) {
    throw new RangeError(`Invalid local time: ${value}. Use HH:mm.`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function getZonedParts(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
  };
}

function civilTimeAsUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, 0, 0);
  return date.getTime();
}

/**
 * Converts local wall-clock time to an instant. Nonexistent local times (for
 * example, a clock skipped by a daylight-saving transition) return null.
 */
function localTimeToInstant(
  date: string,
  minuteOfDay: number,
  timeZone: string,
): number | null {
  const { year, month, day } = parseDate(date);
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  const targetCivilTime = civilTimeAsUtc(year, month, day, hour, minute);
  let timestamp = targetCivilTime;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const local = getZonedParts(timestamp, timeZone);
    const representedCivilTime = civilTimeAsUtc(
      local.year,
      local.month,
      local.day,
      local.hour,
      local.minute,
    );
    const difference = targetCivilTime - representedCivilTime;
    if (difference === 0) break;
    timestamp += difference;
  }

  const local = getZonedParts(timestamp, timeZone);
  return local.year === year &&
    local.month === month &&
    local.day === day &&
    local.hour === hour &&
    local.minute === minute
    ? timestamp
    : null;
}

function parseOptions(options: AvailabilityOptions): ParsedOptions {
  const dateParts = parseDate(options.date);
  assertPositiveInteger(options.durationMinutes, "durationMinutes");
  const slotIntervalMinutes = options.slotIntervalMinutes ?? 15;
  const minimumAdvanceMinutes = options.minimumAdvanceMinutes ?? 30;
  assertPositiveInteger(slotIntervalMinutes, "slotIntervalMinutes");
  if (!Number.isFinite(minimumAdvanceMinutes) || minimumAdvanceMinutes < 0) {
    throw new RangeError("minimumAdvanceMinutes must be a non-negative number.");
  }
  const now = parseInstant(options.now, "now");
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  const ranges = options.ranges.map((range) => {
    const startMinute = parseClockTime(range.desde);
    const endMinute = parseClockTime(range.hasta);
    if (endMinute <= startMinute) {
      throw new RangeError("Each business-hours range must end after it starts.");
    }
    const start = localTimeToInstant(options.date, startMinute, timeZone);
    const end = localTimeToInstant(options.date, endMinute, timeZone);
    return {
      startMinute,
      endMinute,
      start: start ?? Number.NaN,
      end: end ?? Number.NaN,
    };
  });
  // Validate the zone even when there are no opening ranges.
  getZonedParts(
    civilTimeAsUtc(
      dateParts.year,
      dateParts.month,
      dateParts.day,
      12,
      0,
    ),
    timeZone,
  );

  return {
    date: options.date,
    ranges,
    durationMs: options.durationMinutes * 60_000,
    appointments: options.appointments ?? [],
    blockedTimes: options.blockedTimes ?? [],
    now,
    minimumAdvanceMs: minimumAdvanceMinutes * 60_000,
    timeZone,
    tenantId: options.tenantId,
    professionalId: options.professionalId,
  };
}

function blockApplies(block: AvailabilityBlock, options: ParsedOptions): boolean {
  if (
    options.tenantId !== undefined &&
    block.tenant_id !== undefined &&
    block.tenant_id !== options.tenantId
  ) {
    return false;
  }
  if (options.professionalId !== undefined && block.professional_id != null) {
    return block.professional_id === options.professionalId;
  }
  return true;
}

function isSlotAvailableAt(start: number, options: ParsedOptions): boolean {
  const end = start + options.durationMs;
  if (start < options.now + options.minimumAdvanceMs) return false;

  const fitsOpeningRange = options.ranges.some((range) =>
    Number.isFinite(range.start) &&
    Number.isFinite(range.end) &&
    start >= range.start &&
    end <= range.end
  );
  if (!fitsOpeningRange) return false;

  for (const appointment of options.appointments) {
    const isConfirmed = ACTIVE_CONFIRMATION_STATUSES.has(appointment.status);
    const isPending = appointment.status === "pendiente_pago";
    if (!isConfirmed && !isPending) continue;
    if (
      isPending &&
      (appointment.expires_at == null ||
        parseInstant(appointment.expires_at, "appointment expires_at") <= options.now)
    ) {
      continue;
    }
    const appointmentStart = parseInstant(appointment.starts_at, "appointment starts_at");
    const appointmentEnd = parseInstant(appointment.ends_at, "appointment ends_at");
    if (appointmentEnd <= appointmentStart) {
      throw new RangeError("An appointment must end after it starts.");
    }
    if (start < appointmentEnd && end > appointmentStart) return false;
  }

  for (const block of options.blockedTimes) {
    if (!blockApplies(block, options)) continue;
    const blockStart = parseInstant(block.starts_at, "blocked time starts_at");
    const blockEnd = parseInstant(block.ends_at, "blocked time ends_at");
    if (blockEnd <= blockStart) {
      throw new RangeError("A blocked time must end after it starts.");
    }
    if (start < blockEnd && end > blockStart) return false;
  }
  return true;
}

/**
 * Returns valid service start times for the given local date and schedule.
 * Appointment and block intervals use half-open overlap semantics, so
 * back-to-back appointments are allowed. Pending appointments only block while
 * expires_at is later than now. Opening hours are interpreted in timeZone.
 */
export function getAvailableSlots(options: AvailabilityOptions): Date[] {
  const parsed = parseOptions(options);
  const interval = options.slotIntervalMinutes ?? 15;
  const slots = new Map<number, Date>();

  for (const range of parsed.ranges) {
    for (
      let minute = range.startMinute;
      minute < range.endMinute;
      minute += interval
    ) {
      const timestamp = localTimeToInstant(parsed.date, minute, parsed.timeZone);
      if (
        timestamp !== null &&
        isSlotAvailableAt(timestamp, parsed)
      ) {
        slots.set(timestamp, new Date(timestamp));
      }
    }
  }
  return [...slots.values()].sort((a, b) => a.getTime() - b.getTime());
}

/**
 * Revalidates one proposed service start against current hours, notice time,
 * active appointments, and blocks. Call with a fresh `now` immediately before
 * persisting a reservation.
 */
export function isSlotAvailable(
  slot: Date | string,
  options: AvailabilityOptions,
): boolean {
  const timestamp = parseInstant(slot, "slot");
  return isSlotAvailableAt(timestamp, parseOptions(options));
}
