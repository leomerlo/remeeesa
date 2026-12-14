import { screen } from '@testing-library/react'
import { fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ReactElement } from 'react'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthProvider, useMonth } from './MonthContext'

// The clock these tests run under: 25 September 2026.
function Probe({ to }: { readonly to: Date }): ReactElement {
  const { monthStart, goTo } = useMonth()
  return (
    <>
      <span>
        {monthStart.getFullYear()}-{monthStart.getMonth() + 1}
      </span>
      <button
        type="button"
        onClick={() => {
          goTo(to)
        }}
      >
        ir
      </button>
    </>
  )
}

function render(to: Date): void {
  renderWithProviders(
    <MonthProvider>
      <Probe to={to} />
    </MonthProvider>,
  )
}

describe('jumping straight to a month', () => {
  it('lands on the month a date falls in, however far back', () => {
    // A cuota of a purchase made in May is read in a Resumen months
    // later. Walking there with the arrows means counting first.
    render(new Date(2026, 4, 18))
    expect(screen.getByText('2026-9')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'ir' }))

    expect(screen.getByText('2026-5')).toBeInTheDocument()
  })

  it('takes the day for the month it is in, not the day itself', () => {
    render(new Date(2026, 6, 31, 23, 59))
    fireEvent.click(screen.getByRole('button', { name: 'ir' }))
    expect(screen.getByText('2026-7')).toBeInTheDocument()
  })

  it('refuses to go past the month we are living in', () => {
    // The same rule the arrows follow: every screen it feeds is a record
    // of what happened, and a month that has not started has none.
    render(new Date(2027, 0, 8))
    fireEvent.click(screen.getByRole('button', { name: 'ir' }))
    expect(screen.getByText('2026-9')).toBeInTheDocument()
  })
})
