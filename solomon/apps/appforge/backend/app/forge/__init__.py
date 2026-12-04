"""The forge pipeline: plan -> provision BaaS -> codegen -> package -> (deploy).

The single source of truth between every stage is the app-spec (see spec.py). The planner writes it;
the migration renderer, codegen, and deploy all consume the same object — so engines can be swapped
without touching the rest of the pipeline.
"""
