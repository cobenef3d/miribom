/** MediaPipe Face Mesh indices. `R` = subject's right (image left in an un-mirrored photo). */
export const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
/** Both chains run outer canthus -> inner canthus. */
export const EYES = [
  { upper: [33, 246, 161, 160, 159, 158, 157, 173, 133], lower: [33, 7, 163, 144, 145, 153, 154, 155, 133], iris: 468, brow: [70, 63, 105, 66, 107, 46, 53, 52, 65, 55] },
  { upper: [263, 466, 388, 387, 386, 385, 384, 398, 362], lower: [263, 249, 390, 373, 374, 380, 381, 382, 362], iris: 473, brow: [300, 293, 334, 296, 336, 276, 283, 282, 295, 285] },
] as const;
export const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
export const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
export const LIPS_MID = [76, 184, 74, 73, 72, 11, 302, 303, 304, 408, 306, 307, 320, 404, 315, 16, 85, 180, 90, 77, 62, 183, 42, 41, 38, 12, 268, 271, 272, 407, 292, 325, 319, 403, 316, 15, 86, 179, 89, 96];
export const NOSTRILS = [79, 239, 238, 241, 125, 44, 237, 220, 242, 141, 20, 60, 166, 309, 459, 458, 461, 354, 274, 457, 440, 462, 370, 250, 290, 392];
/** Points that barely move with expression: used for pose and for multi-view alignment. */
export const RIGID = [151, 9, 8, 168, 6, 197, 195, 5, 4, 33, 133, 362, 263, 127, 356, 234, 454, 93, 323, 21, 251, 54, 284, 50, 280, 101, 330, 129, 358, 2, 94, 116, 345, 117, 346];
export const PAIRS = [[33, 263], [133, 362], [127, 356], [234, 454], [93, 323], [50, 280], [101, 330], [129, 358], [61, 291], [58, 288], [172, 397], [21, 251], [54, 284], [116, 345]] as const;
/** Mean horizontal visible iris diameter, mm (population SD ≈ 0.5 mm → about ±4 % scale uncertainty). */
export const HVID_MM = 11.7;
/** Mean adult pupil distance (Dodgson 2004: 63 ± 3.7 mm). */
export const PD_MM = 63;

/** Hair, not skin: colour and texture treatments must leave them alone. */
export const BROWS = [70, 63, 105, 66, 107, 46, 53, 52, 65, 55, 300, 293, 334, 296, 336, 276, 283, 282, 295, 285] as const;
