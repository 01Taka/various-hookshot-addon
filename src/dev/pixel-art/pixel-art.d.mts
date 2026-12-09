// pixel-art.mjs の型（テストから使う）
export type RGBAImage = { w: number; h: number; px: Uint8Array };
export type ParsedArt = {
  id: string;
  base: string | undefined;
  outline: string | null | undefined;
  palette: Record<string, string[]>;
  grid: string[][] | null;
};
export type CompiledArt = { id: string; grid: string[][]; palette: Record<string, string[]>; outline: string | null };
export declare const TRANSPARENT: ".";
export declare const HOLE: ",";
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
