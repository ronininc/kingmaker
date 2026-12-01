# Sailing reconstruction

This is the existing local reconstruction of @shekitup's sailing experiment, not the original harness. It starts at (0, 0), heading east. The mark is 1,000 metres north, directly upwind. The budget is 600 steps. Reaching within 25 metres of the mark is a finish. The wind comes from 0 degrees. The boat stalls when it points within 45 degrees of that direction.

Rudder and sail are the two decisions. Rudder is a signed heading change in degrees, -30 to +30, positive to starboard. Sail trim is 0 to 1. Observe exposes position, speed, heading, wind, mark bearing, and distance to the mark. The `terminal` field includes timeout as well as success. Verify's success criterion is `result.completed` equal to true.

```sh
python3 race.py init --run runs/kingmaker
python3 race.py observe --run runs/kingmaker
python3 race.py step --run runs/kingmaker --rudder RUDDER --sail SAIL
python3 race.py verify --run runs/kingmaker
python3 render.py --run runs/kingmaker --out kingmaker-reconstruction.mp4
```
