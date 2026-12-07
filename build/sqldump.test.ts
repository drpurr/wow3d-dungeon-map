import { expect, test } from 'vitest'
import { parseValues } from './sqldump'

test('creature rows: ints, negative floats', () => {
  expect(parseValues('INSERT INTO `creature` VALUES (1,2843,0,1,-14467.8,468.374,15.1064,0.139626,300,300,0,0),(2,7853,36,1,-1.5e2,0,0,0,1,1,5,2);')).toEqual([
    [1, 2843, 0, 1, -14467.8, 468.374, 15.1064, 0.139626, 300, 300, 0, 0],
    [2, 7853, 36, 1, -150, 0, 0, 0, 1, 1, 5, 2],
  ])
})

test('strings: escapes, doubled quotes, NULL, commas and parens inside', () => {
  expect(parseValues("INSERT INTO `t` VALUES (639,'Edwin VanCleef',NULL,'Rhahk\\'Zor','a,b (c)','it''s','x\\\\y');")).toEqual([
    [639, 'Edwin VanCleef', null, "Rhahk'Zor", 'a,b (c)', "it's", 'x\\y'],
  ])
})

test('rejects malformed lines', () => {
  expect(() => parseValues("INSERT INTO `t` VALUES (1,'open);")).toThrow()
  expect(() => parseValues('INSERT INTO `t` VALUES (1,2')).toThrow()
  expect(() => parseValues('INSERT INTO `t` VALUES (1,abc);')).toThrow()
})
