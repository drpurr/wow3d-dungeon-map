export function createUnionFind(n: number) {
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  function find(a: number): number {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]!]!
    return a
  }
  function join(a: number, b: number): void {
    a = find(a)
    b = find(b)
    if (a !== b) parent[a] = b
  }
  return { find, join }
}
