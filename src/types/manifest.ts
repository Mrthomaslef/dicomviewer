export interface PedagogicalManifest {
  formatVersion: "1.0" | "1.1";
  caseId: string;
  title: string;
  modality: "MR" | "CT" | "RX" | "CR" | "DX" | "XA" | "US";
  anatomicalRegion?: string;
  clinicalHistory?: string;
  diagnosis?: string;
  keySliceIndex?: number;
  keyWindowKey?: string;
  /** Résultat du contrôle strict fait à la lecture du DICOM (src/core/identity.ts). Absent : jamais contrôlé, donc pas d'envoi. */
  identity?: { rule: number; ok: boolean; why?: string[] };
  series: SeriesManifest[];
}

export interface SeriesManifest {
  id: string;
  description: string;
  modality: string;
  width: number;
  height: number;
  sliceCount: number;
  // Espacement physique [espacement_ligne_mm, espacement_colonne_mm] pour l'outil règle
  // Absent de certains anciens .tpack : ne jamais supposer une valeur.
  pixelSpacing?: [number, number];
  // 1.1 — Origine de l'espacement : "PixelSpacing" (plan patient), "ImagerPixelSpacing" (plan détecteur), "none"
  spacingSource?: "PixelSpacing" | "ImagerPixelSpacing" | "none";
  // 1.1 — Cosinus directeurs DICOM [ligne x,y,z, colonne x,y,z] en LPS, communs à la série
  orientation?: [number, number, number, number, number, number];
  // 1.1 — Numéro local (0, 1, 2…) du repère spatial partagé entre séries. Jamais l'UID DICOM.
  frameOfReference?: number;
  // 1.1 — Pixels d'origine (Int16) pour le vrai fenêtrage et les UH
  hd?: {
    folderPath: string;
    encoding: "i16-delta-deflate";
    slope: number;
    intercept: number;
    unit: "HU" | "signal";
  };
  // Épaisseur effective après décimation (SliceThickness * step)
  effectiveSliceThickness?: number;
  // Liste des fenêtres pré-rendues (ex: ["default"] en IRM, ["bone", "soft"] en TDM)
  availableWindows: {
    key: string;
    label: string;
    folderPath: string;
    windowCenter?: number;
    windowWidth?: number;
  }[];
  slices: {
    index: number;
    zPosition: number;
    // 1.1 — Centre du premier pixel dans le repère patient (LPS, mm)
    position?: [number, number, number];
    annotations?: AnnotationItem[];
  }[];
}

export interface AnnotationItem {
  id: string;
  type: "arrow" | "circle" | "text";
  // Coordonnées normalisées entre 0 et 1 par rapport à width/height
  points: [number, number][];
  label?: string;
}

/**
 * Rectangle normalisé [0..1] pour l'anonymisation par destruction physique (Burned-in PHI)
 */
export interface BurnedInMaskRect {
  id: string;
  x: number; // [0..1]
  y: number; // [0..1]
  width: number; // [0..1]
  height: number; // [0..1];
}

export interface WindowPresetConfig {
  key: string;
  label: string;
  windowCenter: number;
  windowWidth: number;
}
