# Solomon Auto-Configuration Report

## Executive Summary

Solomon can now recognize many known service types and build safe connector drafts for them.

## What Was Added

- known-service catalog
- deterministic service recognition
- safe draft generation
- clear blocked states for unsupported or low-confidence matches

## How Recognition Works

Solomon looks at:
- service name
- endpoint
- model name
- auth hints
- plain description text

It uses rule-based matching, not free-form guessing, for activation-critical steps.

## Supported Recognized Service Categories

Recognized categories include:
- LLM services
- storage services
- generic REST services
- webhook services
- internal Solomon services

## How Drafting Works

When recognition is strong enough, Solomon makes a draft with:
- connector type
- auth type
- likely capabilities
- base URL or route hints
- safe disabled default

## How Safety And Validation Work

Recognition does not mean activation.

Solomon still requires:
- valid schema
- required fields
- health test
- explicit activation

## Manual Override Still Works

Operators can still build connectors by hand.

Auto-configuration adds help. It does not remove manual control.

## Example

Input:
- `OpenAI`

Result:
- recognized as OpenAI
- OpenAI adapter draft created
- missing key fields still listed if they are not present

## Validation Results

Recognition and draft safety were validated in tests and live route checks.

## Known Limitations

Some recognized storage classes still stay blocked until a native adapter exists.

## Safe Future Expansion Model

New services can be added by extending the catalog and, when needed, adding a new adapter.

