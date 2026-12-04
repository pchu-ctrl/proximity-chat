# Sounds to find

These are made up in code right now and don't sound right. Look for short, clean recordings with
a licence that allows use in a public web app (public domain / CC0 is easiest; CC BY is fine with a
line on the credits page). Good places to look: Wikimedia Commons, Freesound (filter by CC0).

| Sound | Used when | What it does now | Where it lives |
|---|---|---|---|
| Meow | A cat is petted, or is hungry and asking for food | Synthesised "mew" | `meow()` in public/cats.js |
| Purr | A cat is petted | Wikimedia recording (public domain), better but not right | public/music/purr.m4a, `purr()` in public/cats.js |
| Gulp | You have a drink | Synthesised thumps and an "ahh" | `gulp()` in public/drinks.js |
| Chewing | You eat a snack | Synthesised crunches, loud "chik chik chik" | `crunch()` in public/drinks.js |

Also noted: the eaten snack's emoji floats up over your head (the reaction animation), which looks
odd for food.

Drop a file in public/music/ (any common format; it gets converted to .m4a so iPhones play it) and
it can be swapped in without other changes.
