// png.mjs の型（テストから使う）
import type { RGBAImage } from "./pixel-art.mjs";
export declare function encodePng(image: RGBAImage): Uint8Array;
export declare function writePng(file: string, image: RGBAImage): void;
export declare function decodePng(buf: Uint8Array): RGBAImage;
export declare function readPng(file: string): RGBAImage;
