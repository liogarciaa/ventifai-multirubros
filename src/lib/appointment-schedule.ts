export const APPOINTMENT_DURATION_MINUTES = 60;

export const APPOINTMENT_SLOT_TIMES = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
] as const;

export function isAppointmentSlotInPast(
  fecha: string,
  hora: string,
  now = new Date(),
): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "00";
  const currentDate = `${part("year")}-${part("month")}-${part("day")}`;
  if (fecha !== currentDate) return fecha < currentDate;

  const currentMinutes = Number(part("hour")) * 60 + Number(part("minute"));
  const [hours, minutes] = hora.split(":").map(Number);
  return hours * 60 + minutes < currentMinutes;
}
