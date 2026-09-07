# Driver Behavior Agent v0.1

## Purpose

The Driver Behavior Agent is the first production-shaped learning layer in DriverMemory. It consumes only telemetry that has already passed DriverMemory ingestion and the B-HiTech trust gate, then produces context-specific behavioral features, confidence/coverage metadata, and a deterministic portable embedding.

The agent is explainable by design. It does not use an LLM to invent traits and it does not actuate a vehicle.

## Attribution rule

Only samples explicitly marked `driving_mode=human` train the human behavioral embedding.

Samples marked `driver_assist`, `ads`, or `unknown` remain visible in attribution/coverage statistics but are excluded from the embedding. This prevents autonomous-system behavior from being accidentally learned as the passenger's driving style or risk.

## Context segmentation

Version 0.1 groups human samples by the context dimensions currently present in the canonical event schema:

```text
<road_context>:<weather_context>
```

Examples: `urban:dry`, `highway:rain`, and `suburban:snow`.

## Behavioral features

Each context receives eight normalized, interpretable features in the `[0, 1]` range:

1. `acceleration_assertiveness`
2. `braking_assertiveness`
3. `longitudinal_smoothness`
4. `lateral_smoothness`
5. `speed_stability`
6. `acceleration_engagement`
7. `braking_engagement`
8. `lateral_intensity`

Smoothness and stability are derived from valid sequential sample pairs. Missing derivative evidence is represented with a neutral value and zero confidence rather than a fabricated estimate. Normalization constants are explicit MVP reference scales, not actuarial thresholds.

## Behavioral embedding

Embedding version: `dm-behavior-8-v0.1`.

The dimension order is stable and versioned in the same order listed above. The embedding is deterministic: the same approved human-attributed telemetry produces the same vector.

## Confidence and coverage

Coverage reports total stored samples, eligible human-attributed samples, excluded non-human/unknown samples, human-attribution ratio, known road/weather ratios, and context sample share.

Confidence reports evidence sufficiency. Context confidence saturates at 120 samples. Overall embedding confidence uses a 500-human-sample target, feature evidence confidence, and a context-quality adjustment. These are onboarding heuristics, not insurance validation criteria.

## Data gaps

The agent explicitly reports missing evidence such as low human sample count, missing urban/highway/adverse-weather coverage, incomplete road/weather context, or lack of reliable timing pairs.

## B-HiTech agent contract

`DriverBehaviorAgent` implements the reusable `bhitech_core.agents.AdvisoryAgent` shape through `run(AgentContext, payload) -> AgentResult`. Results include structured output, confidence, data gaps, evidence describing the approved telemetry used, and `advisory_only=true`.

## API

`GET /v1/drivers/{driver_id}/behavior` returns the full analysis. `GET /v1/drivers/{driver_id}/profile` remains backwards-compatible at the top level while adding `behavioral_embedding`, `context_profiles`, `coverage`, and `data_gaps`.

## Safety and insurance boundary

The behavioral embedding is descriptive. It is not a steering command, a certified autonomous-driving policy, or an actuarially validated insurance score. `ready_for_insurance_use` remains `false` until a separate validation program establishes appropriate features, cohorts, outcomes, governance, and regulatory handling.
