# Storyboard Output Gates Design

## Goal

Make AI-generated storyboard plans and three-tier prompts resilient to representational drift while keeping invalid or incomplete artifacts out of downstream mapping and media generation.

## Scope

This design covers both AI entry points that produce storyboard prompt text:

- The reviewed AI planning pipeline: scene understanding → beat plan → shot plan → prompt bundle → quality review.
- The independent three-tier prompt generator used by storyboard and split-scene workflows.

It does not alter the explicit legacy episode-shot fallback generator or video-provider request contracts.

## Findings

1. `callStructured` retries any invalid result, but its repair prompt says not to change values. That conflicts with schema failures such as `videoPromptZh` being an object when the contract requires a string. The retry can therefore repeat the failure unchanged.
2. A retry failure propagates the raw `ZodError.message` to the UI. Users see a JSON-like issue array without a stage, artifact type, or remediation.
3. Prompt-bundle batching checks unknown and missing shot IDs, but accepts duplicate bundle IDs and has no explicit non-empty-result gate. Other planning contracts also allow empty beat and shot collections, even though the pipeline cannot create a useful storyboard from them.
4. The three-tier generator asks the vision model for `response_format: json_object` while its prompt requests a raw array and its parser accepts only an array. It also converts object-valued prompt fields with `String(...)`, producing `[object Object]` that can reach media generation.

## Design

### 1. Central structured-output recovery

`callStructured` remains the single gate for typed AI planning artifacts. Its repair request will include a compact, deterministic list of validation issues (field path, expected type, received type) and will require a valid ArtifactEnvelope matching the current artifact type.

The repair instructions may change representation when necessary to comply with the contract: for example, flatten a structured text value into plain text or convert an alias to the required enum. They must preserve the source response's semantic content and must not invent story facts. The request remains JSON-mode and is attempted once only.

If the repaired result is still invalid, `callStructured` will throw a dedicated structured-output error. Its public message identifies the planning artifact type and the first invalid field in Chinese; its diagnostic properties retain the initial and repair validation issues for logs and tests. No invalid artifact is returned or saved.

### 2. Planning artifact completeness gates

The contracts will require at least one generated beat, planned shot, and prompt bundle for a non-empty planning call. The beat plan also requires `shotCountEstimate.min <= shotCountEstimate.max`.

`planScenePrompts` will validate that bundle IDs are an exact one-to-one match for the batch's requested shot IDs: each requested ID appears once, no unrequested IDs appear, and no duplicates appear. Failures identify the batch and the offending IDs.

These checks occur after schema validation and before artifact storage, mapping, or quality review. They protect consumers without weakening the contracts or silently fabricating content.

### 3. Three-tier prompt protocol

The vision prompt generator will use one protocol consistently: ask for a JSON object containing a `prompts` array and parse that same shape. A local validator will check each returned prompt's ID and required text fields before mapping it.

For prompt text values only, the mapping may extract known text-bearing wrapper fields (`text`, `content`, `description`, `prompt`, `value`) and join string arrays into readable text. Other object values are rejected with a field-specific error; they are never coerced with `String(...)`. Returned IDs must correspond one-to-one with the requested scenes, so missing, duplicate, or unknown prompt results fail clearly rather than generating partial or misaligned prompts.

### 4. User-visible errors and observability

The existing catch paths continue to display a toast, but receive concise domain errors such as “动态提示词格式无效：第 2 个提示词包的 videoPromptZh 必须为文本。系统已自动修复一次，请重试。” Console output will include the full diagnostic issues for development support.

No raw model response or API key is exposed in the UI.

## Testing

Tests will be added before production changes and must demonstrate the old behavior fails:

- A prompt bundle with an object-valued `videoPromptZh` triggers corrective repair and is accepted only after the response is a valid string.
- An unrepaired object-valued `videoPromptZh` raises the domain error with the indexed path, not a raw Zod issue array.
- Empty beat/shot/prompt collections, an invalid beat count range, and duplicate prompt-bundle IDs are blocked before mapping.
- The vision generator accepts the specified wrapper object, rejects unsupported object-valued text, and rejects missing, duplicate, or unknown scene IDs.

Focused Vitest suites run first; the full story-planning and relevant prompt-generator suites then run before delivery.

## Non-goals

- Retrying generation more than once per malformed response.
- Guessing missing screenplay facts or filling absent prompts with generic placeholders in the reviewed pipeline.
- Changing user approval, artifact lineage, or video generation behavior.
