# Solomon Multi-Connector Report

## System Overview

Solomon can use more than one reasoning connector in the same evaluation.

## Provider Architecture

Each connector uses the same adapter contract.

This lets Solomon run:
- local deterministic mode
- single provider mode
- tandem multi-provider mode

## How Multi-LLM Execution Works

When multiple reasoning connectors are healthy and enabled:
1. Solomon sends the request to them
2. Solomon collects the results
3. Solomon normalizes the results
4. Solomon applies deterministic synthesis and governance

## How Providers Are Added

Providers are stored as connector records, not as a fixed hardcoded pair.

## Data Server And Historical Reference

Historical data can enter the evaluation through the personal data server and other governed storage paths.

## Governance Flow

Connectors can help.

Governance still decides the final valid output.

## Example Config Shape

The config now supports a connector collection instead of one primary provider plus one backup.

## Example Output

Evaluation results include:
- decision
- reasoning summary
- risks
- next actions
- provider execution trail
- mode and integrity fields

## Validation Results

Local mode, tandem routing, fallback handling, and config behavior were validated in tests and live route checks.

## Known Limitations

Real multi-provider proof still depends on real provider credentials.

