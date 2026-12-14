# Zombie Cure

A BepInEx plugin for People Playground. New items are in the **Extra** tab of the spawn menu (Machinery, Living, Syringes and Clothing sections). Every setting can be changed in game under **Settings → Extra**.

## Syringes
In the Chemistry tab and in Extra → Syringes.
- **Zombie Cure**: turns a zombie back into a person. The cure spreads out from where it's injected, joint by joint, and the green skin fades back.
- **Regrowth**: regrows a whole person from just their head.
- **Petrification**: turns a person to stone, pixel by pixel.

## Machines
- **Vat**: slowly regrows and heals whoever floats in it. Its Cryo setting freezes them instead.
- **X-ray Monitor**: a tall screen that X-rays whoever stands behind it, showing bones, breaks, wounds, lodged bullets and bleeding.
- **Watertight Box**: a resizable box that keeps water out. Activate it to open or close the lid.
- **Oxygen Pump**: refills the air in sealed rooms.

## Tools
- **Speed up time**: hold the mouse button to run time 10x faster.
- **Suture wire**: lay it from a cut-off limb to where it belongs, and the limb gets sewn back on.
- **Cut off**: click a body part and it comes off cleanly, with no wound or bleeding.
- **Limb posing**: with the game paused, the Drag tool poses limbs at their joints instead of pulling them off.
- **Hand grip**: select a hand and press **F**. It grabs whatever it touches; press **F** again to let go.

## Living and clothing
- **Crash Test Dummy**: a lifeless yellow ragdoll full of oil, with target markers.
- **Custom humans**: an editor in the main menu for painting your own humans (skin, flesh, bone). Spawn them from Living.
- **Mask of Decay** and **Metal Mask**: drag one onto a person to put it on. Right-click to recolor or unequip.
- **Paritosiny**: a parasite cap that swallows the head and walks the body around at random, even a corpse.

## Simulation
- **Oxygen**: air in sealed rooms and boxes runs out as people breathe, and they suffocate. Press **O** for the oxygen view.
- **Structural integrity**: loaded planks, beams and poles bend, creak and snap depending on their material. Press **S** for the detail view.
- **Corpse decay**: rigor mortis, then rot over time, then pixel flies pick the body down to the bone.
- **Natural recovery**: for the living, bleeding clots, internal bleeding eases, limbs regain health and lungs re-inflate.
- **Soft-shadow lighting**: game lights cast smooth shadows from solid objects. **F8** toggles it, **Shift+F8** changes quality.

## Also
- A restyled right-click menu with categories and person actions.
- Health reports, name tags and a bullet item.
- A **Staircase** map: the default map with a huge stepped pyramid.
- A performance overhaul: multithreaded physics, adaptive load levels, sleeping dead ragdolls and offscreen culling.
- Contraptions and copy/paste keep this mod's objects and their state.

## Install
Launchpad installs BepInEx 5 automatically if the game doesn't have it, then puts `ZombieCure.dll` and `MoonSharp.Interpreter.dll` (the Lua interpreter it needs) in `BepInEx/plugins`.
