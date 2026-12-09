// pixel-art.mjs の型（テストから使う）
export type RGBAImage = { w: number; h: number; px: Uint8Array };
export type ParsedArt = {
  id: string;
  base: string | undefined;
  /** 縁取りの色。1 色（ベタ塗り）か 2 色（明・暗）、"auto"（接する部品の色から決める）。null は縁取りなし、undefined は書いていない（ベースから引き継ぐ） */
  outline: string[] | "auto" | null | undefined;
  palette: Record<string, string[]>;
  grid: string[][] | null;
};
export type CompiledArt = { id: string; grid: string[][]; palette: Record<string, string[]>; outline: string[] | "auto" | null };
export declare const TRANSPARENT: ".";
export declare const HOLE: ",";
export declare const AUTO: "auto";
export declare const INHERIT: "-";
export declare class ArtError extends Error {}
export declare function parseArt(text: string, id: string): ParsedArt;
export declare function compileArt(id: string, readSource: (id: string) => string | undefined): CompiledArt;
export declare function renderArt(art: CompiledArt): RGBAImage;
export declare function listArt(artDir: string, kind: "items" | "templates"): string[];
export declare function fileSource(artDir: string): (id: string) => string | undefined;
export declare function loadArt(artDir: string, id: string): RGBAImage;
export declare function enlarge(image: RGBAImage, scale: number): RGBAImage;
export declare function sideBySide(images: RGBAImage[], gap?: number): RGBAImage;
