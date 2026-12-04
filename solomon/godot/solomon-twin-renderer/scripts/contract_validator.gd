class_name SolomonContractValidator
extends RefCounted

## Godot-side contract validation, mirroring the server boundary
## (server/src/runtime/godot/godot-contract.ts). Fails closed: an invalid
## request is rejected before any scene is built or captured.

const SCHEMA_VERSION := "1.0.0"
const REQUEST_AUTHORITIES := ["DERIVED_VISUALIZATION", "SIMULATED", "RECONSTRUCTION", "USER_SUPPLIED_MODEL", "PLANNED"]
const MODES := ["HEADLESS_CAPTURE", "INTERACTIVE", "MANIFEST_ONLY"]
const SCENE_TEMPLATES := ["evidence_workspace_v1"]
const REGION_TYPES := ["PASSAGE", "ROW", "FIGURE", "TABLE", "CODE_BLOCK", "OBJECT_REGION", "SCREENSHOT_REGION", "TIMELINE_EVENT"]

static func validate(req) -> Array:
	var errors: Array = []
	if typeof(req) != TYPE_DICTIONARY:
		return ["request must be an object"]
	if not req.has("schemaVersion"):
		errors.append("schemaVersion is required")
	elif req["schemaVersion"] != SCHEMA_VERSION:
		errors.append("unsupported schemaVersion: %s" % str(req["schemaVersion"]))
	for f in ["requestId", "missionId", "projectTwinId", "requestedAt"]:
		if not (req.has(f) and typeof(req[f]) == TYPE_STRING and not (req[f] as String).is_empty()):
			errors.append("%s is required" % f)
	if not MODES.has(str(req.get("mode", ""))):
		errors.append("invalid mode")
	if not REQUEST_AUTHORITIES.has(str(req.get("authority", ""))):
		errors.append("invalid authority")
	if not SCENE_TEMPLATES.has(str(req.get("sceneTemplate", ""))):
		errors.append("invalid sceneTemplate")

	var object_ids := {}
	var objects = req.get("objects", null)
	if typeof(objects) != TYPE_ARRAY:
		errors.append("objects must be an array")
	else:
		for i in objects.size():
			var o = objects[i]
			if typeof(o) != TYPE_DICTIONARY:
				errors.append("objects[%d] must be an object" % i)
				continue
			for f in ["objectId", "twinType", "label", "authority"]:
				if not (o.has(f) and typeof(o[f]) == TYPE_STRING and not (o[f] as String).is_empty()):
					errors.append("objects[%d].%s is required" % [i, f])
			if o.has("objectId"):
				object_ids[str(o["objectId"])] = true

	var anchors = req.get("evidenceAnchors", null)
	if typeof(anchors) != TYPE_ARRAY:
		errors.append("evidenceAnchors must be an array")
	else:
		for i in anchors.size():
			var a = anchors[i]
			if typeof(a) != TYPE_DICTIONARY:
				errors.append("evidenceAnchors[%d] must be an object" % i)
				continue
			for f in ["anchorId", "sourceObjectId", "authority"]:
				if not (a.has(f) and typeof(a[f]) == TYPE_STRING and not (a[f] as String).is_empty()):
					errors.append("evidenceAnchors[%d].%s is required" % [i, f])
			if not REGION_TYPES.has(str(a.get("regionType", ""))):
				errors.append("evidenceAnchors[%d] invalid regionType" % i)
			var reg = a.get("normalizedRegion", null)
			if reg != null and typeof(reg) == TYPE_DICTIONARY:
				for c in ["x", "y", "width", "height"]:
					var v = reg.get(c, null)
					if typeof(v) != TYPE_FLOAT and typeof(v) != TYPE_INT:
						errors.append("evidenceAnchors[%d].normalizedRegion.%s out of range" % [i, c])
					elif float(v) < 0.0 or float(v) > 1.0:
						errors.append("evidenceAnchors[%d].normalizedRegion.%s out of range" % [i, c])

	var gov = req.get("governance", null)
	if typeof(gov) != TYPE_DICTIONARY:
		errors.append("governance is required")
	else:
		if gov.get("providerTokenRequired", true) != false:
			errors.append("governance.providerTokenRequired must be false")
		if str(gov.get("networkAccess", "")) != "DENIED":
			errors.append("governance.networkAccess must be DENIED")

	return errors
