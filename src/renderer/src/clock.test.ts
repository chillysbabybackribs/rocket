import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clockText, msToNextMinute } from './clock.ts'

const at = (hours: number, minutes: number, seconds = 0, ms = 0): Date => new Date(2026, 9, 22, hours, minutes, seconds, ms)

test('the clock is 12-hour with no AM or PM', () => {
  assert.equal(clockText(at(10, 45)), '10:45')
  assert.equal(clockText(at(13, 5)), '1:05')
  assert.equal(clockText(at(0, 0)), '12:00')
  assert.equal(clockText(at(12, 30)), '12:30')
  assert.equal(clockText(at(23, 59)), '11:59')
})

test('the clock wakes just after the minute turns', () => {
  assert.equal(msToNextMinute(at(10, 45, 0, 0)), 60_050)
  assert.equal(msToNextMinute(at(10, 45, 59, 900)), 150)
})
