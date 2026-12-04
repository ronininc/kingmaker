class_name SolomonAuthority
extends RefCounted

## Authority / truth-state model, mirrored from the shared contract.
## Godot renders derived visualizations, simulations, and reconstructions —
## never promoted reality. A visible disclaimer is required for these states.

const COLORS := {
	"DERIVED_VISUALIZATION": Color(0.36, 0.62, 0.94),
	"SIMULATED": Color(0.95, 0.62, 0.24),
	"RECONSTRUCTION": Color(0.66, 0.52, 0.92),
	"USER_SUPPLIED_MODEL": Color(0.60, 0.60, 0.66),
	"PLANNED": Color(0.50, 0.72, 0.60),
	"DEGRADED": Color(0.85, 0.45, 0.35),
	"SOURCE_CAPTURE": Color(0.40, 0.78, 0.72),
	"OBSERVATION_NOT_TRUTH": Color(0.55, 0.55, 0.60),
}

const DISCLAIMERS := {
	"DERIVED_VISUALIZATION": "DERIVED VISUALIZATION — rendered from governed data; not independent evidence or physical validation.",
	"SIMULATED": "SIMULATED — this did not occur in the real world and does not validate real-world behavior.",
	"RECONSTRUCTION": "RECONSTRUCTION — an approximate rebuild, not a direct recording of what occurred.",
	"USER_SUPPLIED_MODEL": "USER-SUPPLIED MODEL — provenance and accuracy are the operator's responsibility.",
	"PLANNED": "PLANNED — not executed; no real-world side effect has occurred.",
	"DEGRADED": "DEGRADED RENDER — requested fidelity was not achieved.",
}

const REQUIRES_DISCLAIMER := ["DERIVED_VISUALIZATION", "SIMULATED", "RECONSTRUCTION", "USER_SUPPLIED_MODEL", "PLANNED", "DEGRADED"]

static func color_for(authority: String) -> Color:
	return COLORS.get(authority, Color(0.5, 0.5, 0.55))

static func disclaimer_for(authority: String) -> String:
	return DISCLAIMERS.get(authority, authority)

static func requires_disclaimer(authority: String) -> bool:
	return REQUIRES_DISCLAIMER.has(authority)

static func support_color(support: String) -> Color:
	match support:
		"supports":
			return Color(0.36, 0.72, 0.46)
		"conflicts":
			return Color(0.86, 0.36, 0.36)
		_:
			return Color(0.55, 0.55, 0.60)
