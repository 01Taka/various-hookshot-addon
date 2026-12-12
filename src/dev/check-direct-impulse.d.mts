// check-direct-impulse.mjs の型（tests/rules/direct-impulse.test.ts から import するため）
/** src のフォルダ */
export declare const SRC_ROOT: string;
/** 許された場所の外で、プレイヤーに直接 applyImpulse している行（"相対パス:行" の一覧） */
export declare function findDirectImpulses(root?: string): string[];
