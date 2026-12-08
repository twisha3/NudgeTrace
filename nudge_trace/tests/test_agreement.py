import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "eval"))
from agreement import cohen_kappa, fleiss_kappa
assert cohen_kappa(list("aabb"), list("aabb")) == 1.0
assert abs(cohen_kappa(list("aabb"), list("abab")) - 0.0) < 1e-9
# hand-computed: po=0.70, pe=0.54 -> kappa=0.16/0.46
a = ["y"] * 25 + ["y"] * 10 + ["n"] * 5 + ["n"] * 10 ; b = ["y"] * 25 + ["n"] * 10 + ["y"] * 5 + ["n"] * 10
assert abs(cohen_kappa(a, b) - 0.16 / 0.46) < 1e-9
assert fleiss_kappa([["a", "a", "a"], ["b", "b", "b"], ["a", "a", "a"], ["b", "b", "b"]]) == 1.0
# Wikipedia Fleiss example (10 subjects, 14 raters, 5 categories) -> 0.210
rows = [[0,0,0,0,14],[0,2,6,4,2],[0,0,3,5,6],[0,3,9,2,0],[2,2,8,1,1],[7,7,0,0,0],[3,2,6,3,0],[2,5,3,2,2],[6,5,2,1,0],[0,2,2,3,7]]
rat = [sum(([c] * n for c, n in enumerate(r)), []) for r in rows]
assert abs(fleiss_kappa(rat) - 0.210) < 0.001
print("agreement tests OK")
