// check-effect-source.mjs の型（tests/rules/effect-source.test.ts から import するため）
/** src のフォルダ */
export declare const SRC_ROOT: string;
/** 許された場所の外で、効果を誰が付けたか（effectSource など）を読んでいる行（"相対パス:行" の一覧） */
export declare function findEffectSourceReads(root?: string): string[];
