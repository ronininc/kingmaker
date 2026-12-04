#!/usr/bin/env python3
"""Mock daemon that EXITS IMMEDIATELY without ever printing a ready line — proves the TS manager's
readiness promise settles (rejects) on a crash-before-warm instead of hanging every queued call (P0)."""
import sys
sys.exit(1)
