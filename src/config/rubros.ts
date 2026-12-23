export const RUBROS = {
  barberia: {
    label: "Barbería",
    theme_id: "barberia-classic",
    services: [
      { name: "Corte clásico", durationMinutes: 30 },
      { name: "Fade", durationMinutes: 40 },
      { name: "Arreglo de barba", durationMinutes: 25 },
      { name: "Corte y barba", durationMinutes: 55 },
    ],
  },
  manicuria: {
    label: "Manicuría",
    theme_id: "manicuria-soft",
    services: [
      { name: "Manicuría express", durationMinutes: 30 },
      { name: "Esmaltado semipermanente", durationMinutes: 60 },
      { name: "Kapping", durationMinutes: 75 },
      { name: "Uñas esculpidas", durationMinutes: 120 },
    ],
  },
  estetica: {
    label: "Estética",
    theme_id: "estetica-balance",
    services: [
      { name: "Limpieza facial", durationMinutes: 60 },
      { name: "Peeling", durationMinutes: 45 },
      { name: "Lifting de pestañas", durationMinutes: 60 },
      { name: "Depilación facial", durationMinutes: 30 },
    ],
  },
  peluqueria: {
    label: "Peluquería",
    theme_id: "peluqueria-salon",
    services: [
      { name: "Corte", durationMinutes: 40 },
      { name: "Brushing", durationMinutes: 45 },
      { name: "Coloración", durationMinutes: 120 },
      { name: "Balayage", durationMinutes: 180 },
    ],
  },
} as const;

export type RubroId = keyof typeof RUBROS;
export type RubroPreset = (typeof RUBROS)[RubroId];
