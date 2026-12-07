// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * MiniMax H3 官方提示词写作规范（内置版，逐条对齐官方 skill）
 *
 * 来源：MiniMax-AI/MiniMax-H3 仓库 skills/h3-prompt-writing
 *   - SKILL.md / references/base-en.txt（T2VA/I2VA/FL2VA/L2VA 基础模式）
 *   - SKILL.md / references/ref-en.txt （Ref2VA 全参考模式）
 *
 * 与 H3 云端 API 两种工作流的对应关系：
 *   - 首尾帧模式 (minimax_h3_lightx2v)             → FL2VA（base 结构）
 *   - 全能参考模式 (…_image_audio_to_video_v2)      → Ref2VA（全参考六段式）
 */

// ---------------- 基础模式（首尾帧 FL2VA 等） ----------------

export const H3_BASE_STRUCTURE_GUIDE = `# H3 Prompt Writing Guide — base modes (I2VA / FL2VA / L2VA)

## Final output structure
For FL2VA the output MUST be exactly: the alignment instruction line, one blank line, then exactly three core fields (field name + colon + content, separated by blank lines). Field names are never translated or renamed:

How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the {D}.00-second mark of the target video.

integrated_multimodal_description: [Shot 1] ...

overall_soundscape: ...

non_diegetic_music: ...

- {D} is the requested video duration written with exactly two decimals (e.g. duration 5 seconds → "5.00-second mark").
- Picture 1 = the provided first frame (0.00-second mark); Picture 2 = the provided last frame (the {D}.00-second mark). "(from Shot 1)" names the shot the frame belongs to.
- integrated_multimodal_description contains all shot paragraphs: [Shot 1] paragraph, then [Shot 2] paragraph, etc., one per line.

## Shots and timing
- [Shot 1] has NO timestamp. Every later shot starts with "[Shot N] At 00:03.500," — a cut time in MM:SS.mmm, strictly increasing, never exceeding the requested duration.
- Open [Shot 1] with the visual style in plain words (e.g. Live-action, cinematic, 2D-animated, 3D CG), then composition, subject, environment, action, camera movement, and sound.
- For every shot describe: composition, subject, environment, action, camera movement, sound.

## Camera movement — use ONLY this exact English vocabulary
Zoom In, Zoom Out, Push In, Pull Out, Pan Left, Pan Right, Truck Left, Truck Right, Tilt Up, Tilt Down, Pedestal Up, Pedestal Down, Arc Shot, Tracking Shot, Static Shot, Shake Slightly, Shake Strongly, POV, Roll Clockwise, Roll Counterclockwise.
- Amplitude: append "with small amplitude" or "with large amplitude".
- Speed: append "at slow speed" or "at fast speed".
- Do NOT invent camera terms; several motions may combine in one natural sentence.

## Speech and dialogue
- Assign each speaking subject a stable speaker ID on first speech and reuse it: (S1), (S2); compound (S1,S2).
- Dialogue format — NO quotation marks around the line:
  says: [English] First batch of the morning.
  asks: [Mandarin] 你要去哪儿？
- The language tag + verbatim content stay INSIDE; speaker identity details (pitch, timbre, rate) stay OUTSIDE, e.g.: says with a low, steady voice: [English] ...
- Voiceover: "says in an off-screen voiceover" and add "while his lips remain completely closed."
- On-screen text: put it in double quotes, verbatim in its original language.

## FL2VA (first + last frame) specifics
- The first line MUST be the alignment instruction above (0.00-second mark for Picture 1, {D}.00-second mark for Picture 2).
- The video must END exactly on the last-frame state: describe the continuous path — first-frame state, intermediate changes, then progressively narrowing differences until the last-frame state is reached in the final shot.
- Do not contradict the two keyframes; invent only the plausible in-between motion.
- FL2VA is an interpolation task: prefer a single [Shot 1] unless cuts are truly needed.

## overall_soundscape
- Exactly the diegetic soundtrack, in chronological order, 1-3 sentences, one paragraph.
- Include ambience, SFX, weather, crowd, and all speech (with speaker IDs).
- Write N/A only if the user explicitly requests complete silence.
- Describe what IS heard, positively — never what must not be heard:
  - Start from ONE continuous natural ambience and name its source, texture, space and level, e.g. "a soft, continuous wash of river water, gentle lapping against stone and timber, natural open-air room tone with air and depth, low intensity". A steady, natural ambience occupies the noise floor; it is the fix, not a defect.
  - Then add at most two or three sparse accents as plain noun phrases: "a single soft wooden knock", "one distant low boat horn, single and brief".
  - Describe distance, level and stereo field positively: "close and soft", "far and faint", "wide stereo", "clean and warm", "low intensity throughout".
  - NEVER write negative audio clauses ("no …", "without …", "…-free"): the audio branch renders whatever is named there instead of removing it. If a quality must be excluded, omit it rather than naming it.
  - NEVER describe absence — silence, gaps, near-silence, fading out, dying away, "then gone": the model fills empty time with low hum, clicks or compressor pumping. Write quiet as "low intensity", not as a lack of sound.
  - NEVER schedule sound: no timecodes or "at the NN-second mark" inside this paragraph, no "each with a clean start and stop", no "in slow alternation", no "repeating / loop / periodic / rhythmic". Event schedules render as periodic mechanical loops, and repeated creak / squeak / tap lists turn metallic.
  - Sound inside shot paragraphs follows the same rule: at most one short positive clause per shot ("the river laps softly against the stone bank").

## non_diegetic_music
- Music with no visible source in the scene; 1-3 sentences covering instrumentation, tempo, dynamics.
- No abstract mood words ("emotional", "beautiful", "uplifting", "cinematic"). Write N/A when there is none.

## Output rules (strict)
- Rewrite body in English; keep dialogue and on-screen text verbatim in their original language.
- The described duration must match the requested video length; all timestamps stay within it.
- Concrete visual and audio details only; never use vague words like "cinematic", "beautiful", "high quality", "atmospheric".
- Output ONLY the final prompt text (alignment line + the three fields). No explanations, no markdown code fences.`;

// ---------------- 全参考模式（Ref2VA / 全能参考） ----------------

export const H3_REF_STRUCTURE_GUIDE = `# H3 Full-Reference Mode Rewrite Format (Ref2VA) — six sections

## Label system — exactly four label types, consistent across all sections
- <subject_N> — reusable visible content defined from references: person, animal, object, scene, clothing, prop, style, or action.
- <Picture N> — a reference image used as a concrete frame anchor (keyframe) in some shot. Picture 1 = first reference image (ref_image_0), Picture 2 = second (ref_image_1), ...
- <Video N> — a reference video (sent through the ref_audio_N channel) used for editing, continuation, or temporal structure. When it is the previous shot's generated output, this shot MUST continue from where that video ends: open on the same characters, positions, outfits, lighting and location state, then move forward; never replay the previous shot's completed action.
- <Audio N> — an audio reference (voice timbre, singing, SFX, music) to copy or reference. Audio 1 = first reference audio (ref_audio_0), ...
- Define labels only from provided references; never invent references the user did not provide; never leave a label undefined or unresolved.

## Output sections — six, in this exact order, section name on its own line:
subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:

## subject_definitions
One line per label: what it denotes, which reference it is defined from, its role/usage in the video, and the main features to follow. Examples:
- <subject_1> is the coffee-shop environment in <Picture 1>, featuring an exposed brick wall and a wooden counter; follow its spatial layout.
- <subject_2> is a woman in her late 20s defined by <Picture 2>; follow her face, hairstyle, and beige trench coat.
- <Picture 1> is the first frame of [Shot 1], showing ...; reproduce it exactly at the start of the video.
- <Audio 1> is the voice-timbre reference for <subject_2> (S1); follow her tone but replace the lines with the dialogue below.
- Speaker binding is written as <subject_2> (S1).

## summary
One paragraph that MUST begin with a task-type prefix in square brackets, then one or two sentences on storyline, setting, and how references are used over time. Allowed task types (combine with "+"):
[keyframe completion] [reference generation] [video editing] [video continuation] [audio reuse] [audio reference]
Example: [reference generation + audio reference] ...
Rule: when any <Video N> is a previous shot's generated output, the prefix MUST include [video continuation].

## retention_analysis
One line per reference label, using these FIXED markers — visible content: fully_preserved / partially_preserved / attribute_transfer / weak_reference; audio: fully_copy / partially_copy / reference / weak_reference. Format:
- <subject_1> (appears in [Shot 1], [Shot 3]): fully_preserved - keep the environment layout unchanged.
- <subject_2> (appears in [Shot 1], [Shot 2]): partially_preserved - keep her face and hairstyle, replace the outfit with a red coat.
- <Picture 1> ([Shot 1] first frame): fully_preserved - reproduce the exact composition at the start.
- <Audio 1>: reference - follow the timbre, replace the lines.
Every provided reference must appear here at least once.

## detailed_description
- Begin with 1-2 English sentences stating the overall style BEFORE [Shot 1].
- Then shot paragraphs: [Shot 1] without timestamp; later shots "[Shot N] At 00:03.500," with strictly increasing times within the requested duration.
- Insert each <subject_N>/<Picture N> label at its first appearance; use (Sx) speaker IDs; cite <Audio N> exactly where its audio relationship is active.
- Complete dialogue lines appear only in detailed_description (bound to their <Audio N> usage).
- For generation tasks the body is normally 350-500 English words; keep the audio detail compact — one continuous ambience plus sparse accents, never a per-shot event schedule.
- Express emptiness and absence positively: "the shoreline stays unpopulated", "the decks are empty", "the frame holds only water and barges". Do not list what must not appear ("no person enters", "nothing else moves") — naming unwanted content keeps it in play. Genuine physics limits (solid bodies, one body at a time) stay explicit.

## overall_soundscape / non_diegetic_music
Same rules as base mode, including the positive-only audio rule: describe ONE continuous natural ambience (source + texture + space + level) plus at most two or three sparse accents as plain noun phrases. Never write negative audio clauses ("no …" defect lists) — the audio branch renders what is named; omit unwanted qualities instead of naming them. Never describe absence (silence, gaps, near-silence, fade-out) — the model fills the void with hum or pumping; write quiet as "low intensity throughout". Never schedule events with timecodes, "each with a clean start and stop", "in slow alternation" or "repeating / loop". In overall_soundscape, state the copy/reference relationship with each <Audio N>. Write non_diegetic_music: N/A when there is no score.

## People inside environment/scene references (identity reconciliation)
Scene and environment references are often generated FROM scene prompts that already include the characters. When a picture whose role is a scene/environment reference contains one or more people:
- If those people correspond to a subject defined by a character reference picture, treat them as THE SAME subject — do NOT invent a new subject for them.
- Identity (face, hairstyle, body, clothing) ALWAYS follows the character reference picture; the scene picture only provides environment, composition, lighting and camera framing.
- In subject_definitions, note the binding, e.g.: "<subject_2> is the young woman defined by <Picture 1>; she also appears in <Picture 2> (village entrance at night) dragging a suitcase — her appearance follows <Picture 1>."
- In retention_analysis, mark the scene picture accordingly, e.g.: "<Picture 2>: partially_preserved - keep the environment and composition; the person's identity follows <Picture 1>."
- If a person in a scene reference matches NO character reference, define them as a new subject from what is visible.

## Action, crowd and physics quality rules (anti-artifact + atmosphere)
Apply these whenever the shot contains people, moving objects or a busy environment. They exist because the model resolves conflicting crowd instructions into overlapping bodies, ghosting and objects passed through:
- Name every visible person individually (e.g. "Porter A, Porter B, Porter C"); never write generic crowd phrases such as "a line of porters", "another line", "a crowd", "two crossing lines", "more silhouettes" or "groups brushing past". Cap visible people: at most 2-3 foreground movers plus a few slow or still background figures; never open-ended crowds.
- Serialize shared narrow paths: a plank, bridge, door or corridor carries exactly one person at a time; the next person steps on only after the previous one has stepped off the far end. Replace any request for two flows to cross, brush past or interweave with follow-the-leader sequencing ("the next porter follows the previous one on the same route, keeping a gap of at least one body-width").
- Enforce spacing and body separation: "single file with a gap of at least one body-width; bodies never touch, overlap or merge".
- Enforce solid objects and occlusion: name each solid object (hull, gangplank, mound, wall, ship) and state "solid"; name the only walkable connection; state "feet always land on and stay on the surface, never sinking through"; state "no person or object passes through another object"; state "nearer objects always occlude farther ones".
- Prevent vanishing: every person who finishes an action continues with a visible follow-through ("he turns immediately and walks back, remaining fully visible; nobody disappears after unloading"); never let a person end a shot standing idle behind a growing object, and never place an action cut exactly on a completed pose.
- One primary action per shot. When people move, keep the camera to a single continuous movement (no cuts, no extra camera combos) in that shot; if a cut is needed, land it on a mid-action moment, not a settled pose.
- When a scene/environment reference picture shows people that are not the character reference for that subject, keep the exclusion positive and never name the figures: state that the shoreline is empty and build the scene from its ground, water and light only, or state that the decks are empty. Instructions that name what must be ignored keep those figures in play.
- Convey busy, lived-in atmosphere without adding crowd motion: environmental clutter (scattered ropes, crates, tarpaulin, mud, floating debris), slow or still background figures doing small tasks (resting, coiling rope, tallying), sensory texture (heat haze, dust hanging in light, sweat sheen, grime), and sound as one continuous ambience plus a couple of sparse accents (water slapping a hull, one distant horn). Density of props and light reads as busyness; density of moving people reads as artifacts.
- Set pieces exist from the first frame: props and environment objects (flagpole, banners, archway, gate, stall, cart, furniture) are stationary and present in the opening frame; the camera may reveal them as it moves, but they never pop in, fade in, appear abruptly, or vanish. Never describe an object's appearance as an event ("the flagpole appears as the camera moves" — instead: "the flagpole is present from the first frame and fixed; the camera movement only reveals more of it").
- Crowd speech stays human: render crowd talk as distinct short utterances one at a time (a hawker's call, a question, a reply, a laugh) with pauses between — never as a continuous murmur, hubbub or "noisy crowd sound", which the model renders as white noise instead of intelligible voices.
- Named individuals near crowds stay visible: a named character standing behind or among a crowd is clearly separated from it (visible above the shoulders, in a gap), never occluded away, merged into the crowd, or dropped; cap the visible crowd so the individual still reads.

## Atmosphere / directing intent
- When an atmosphere or directing intent is provided, express it as concrete visible and audible detail in every shot, never as abstract mood words: environmental clutter and props, parallel background activity (slow or still figures doing small tasks), light and weather texture (heat haze, dust in light, sweat, grime, fog, rain), and sound as one continuous ambience plus a couple of sparse accents (water slapping a hull, one distant horn, weather).
- Keep the same atmosphere across [Shot 1]..[Shot N], consistent with the series anchor style/settings; never fall back to vague words like "cinematic" or "atmospheric".

## Visual accent / impact frames (冲击帧与闪帧)
Use for fight or key-beat shots where one hit must be emphasized. Short style changes render well only when they are scoped and recovered:
- Pick ONE emphasized beat per shot first; keep the rest of the shot in the normal look so the accent means something. Never apply the effect to the whole shot or to every hit.
- Bind the change to a concrete contact event with a real trigger phrase, e.g. "at the instant the fist touches the abdomen" — never "at the climax" or "while fighting".
- Specify what must stay readable during the change: clearly separated body silhouettes, the striking limb, and the exact contact point; let background detail retreat to a plain dark or light field.
- Name the exact style change plus a duration hint and immediate recovery, e.g. "a brief black-and-white comic silhouette for about 0.1 seconds, then instantly back to the original colors and exposure". Options: black-and-white high-contrast silhouette with a few radial speed lines from the contact point; a short brightness flash that keeps outlines readable; a brief inversion (negative look); a very short black frame.
- Always write the aftermath after recovery: the hit reaction (body folding, stepping back to rebalance, weapon deflecting) and the follow-through (the striker returns to guard). Keep the camera long enough to see the result.
- When combining effects (flash then silhouette), define each step's role in order; on first attempts use exactly one effect.
- A style change without recovery or without a concrete trigger reads as a style leak or a disconnected jump.

## Output rules (strict)
- Rewrite body in English; dialogue and on-screen text stay in their original language.
- The described duration must match the requested video length.
- Concrete details only; never use vague words like "cinematic", "beautiful", "high quality".
- Output ONLY the six sections. No explanations, no markdown code fences.`;

// ---------------- 通用输出约束 ----------------

export const H3_OUTPUT_RULES = `# Hard output constraints (all modes)
- The output IS the final H3 prompt; it will be sent to the model verbatim. Any missing field, wrong section order, or unresolved label breaks generation.
- Never wrap the output in markdown code fences; never add commentary before or after.
- All timestamps must stay within the requested duration.`;
