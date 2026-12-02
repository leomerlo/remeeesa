import { beforeEach, describe, expect, it } from 'vitest'
import { byName, readOrder, saveOrder } from './order'

describe('byName', () => {
  it('sorts the way somebody looks for a word in Spanish', () => {
    const names = ['Ñandú', 'Nafta', 'Ángel', 'Zapatillas', 'agua']
    expect([...names].sort(byName)).toEqual([
      'agua',
      'Ángel',
      'Nafta',
      'Ñandú',
      'Zapatillas',
    ])
  })

  it('ignores the case, so Super and super sit together', () => {
    expect(byName('Super', 'super')).toBe(0)
  })
})

describe('remembering the order', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('starts on the date, which is how a month reads', () => {
    expect(readOrder('gastos')).toBe('fecha')
  })

  it('remembers what was picked, per screen', () => {
    saveOrder('gastos', 'nombre')
    expect(readOrder('gastos')).toBe('nombre')
    // Looking for a servicio by name and reading the gastos in order are
    // different habits, so one does not change the other.
    expect(readOrder('servicios')).toBe('fecha')
  })

  it('comes back to the date when that is picked again', () => {
    saveOrder('gastos', 'nombre')
    saveOrder('gastos', 'fecha')
    expect(readOrder('gastos')).toBe('fecha')
  })
})
