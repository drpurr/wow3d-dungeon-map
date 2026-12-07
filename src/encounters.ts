const groups: Record<string, readonly string[]> = {
  'Warder Stilgiss & Verek': ['Warder Stilgiss', 'Verek'],
  'The Seven': ["Anger'rel", "Dope'rel", "Doom'rel", "Gloom'rel", "Hate'rel", "Seeth'rel", "Vile'rel"],
}

export function matchesEncounter(spawn: string, stop: string): boolean {
  return spawn.split(' or ').some((name) => name === stop || groups[stop]?.includes(name))
}
