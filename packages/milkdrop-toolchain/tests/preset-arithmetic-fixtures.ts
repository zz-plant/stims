export const PRESET_A = `
title=Tunnel Base
author=Geiss
decay=0.98
zoom=1.02
rot=0.01
wave_r=0.2
wave_g=0.2
wave_b=0.2
per_frame_init_1=q1 = 1.05;
per_frame_init_2=q2 = 0.04;
per_frame_1=q3 = q1 + 0.01;
per_frame_2=q4 = q2 * 2;
per_frame_3=q10 = 7;
per_frame_4=zoom = q3;
per_frame_5=rot = q4;
`.trim();

export const PRESET_B = `
title=Bioluminescent Style
author=Rovastar
decay=0.95
zoom=0.99
rot=-0.2
wave_r=0.1
wave_g=0.9
wave_b=0.8
per_frame_init_1=q1 = 0.25;
per_frame_init_2=q2 = 0.75;
per_frame_1=q3 = q1 + 0.1;
per_frame_2=q4 = q2 - 0.05;
per_frame_3=wave_r = q3;
per_frame_4=wave_g = q4;
per_frame_5=zoom = 0.5;
`.trim();
