class_name LifeKitDice
extends RefCounted
## The kit's own dice: the engine's LifeRng (PCG32), seeded from a key such as [world seed, "name", 12]. The same key
## gives the same numbers on any machine and in any port, unlike Godot's hash() and RandomNumberGenerator, whose
## formulas are Godot's own. The world's dice (w.rng) are never touched.
##
## key(parts): FNV-1a 64 over the UTF-8 bytes of the parts joined by "|" (each part as str()), kept as the signed
## 64-bit pattern GDScript uses. Offset 0xcbf29ce484222325, prime 0x100000001b3, multiply wraps mod 2^64.

const _OFFSET := -3750763034362895579   # 0xcbf29ce484222325 as a signed 64-bit int
const _PRIME := 1099511628211           # 0x100000001b3


## The seed for a key: FNV-1a 64 of "|".join(parts).
static func key(parts: Array) -> int:
	var words := PackedStringArray()
	for p in parts:
		words.append(str(p))
	var h := _OFFSET
	for b in "|".join(words).to_utf8_buffer():
		h = (h ^ b) * _PRIME
	return h


## A fresh LifeRng seeded from the key (default stream).
static func rng(parts: Array) -> LifeRng:
	return LifeRng.new(key(parts))
