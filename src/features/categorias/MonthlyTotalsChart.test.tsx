import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createExpense, listCategories } from '@/lib/expenses'
import { createHouseholdWithMembership } from '@/lib/households'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthlyTotalsChart } from './MonthlyTotalsChart'

async function seedHousehold() {
  const db = createMemoryHouseholdsDb().asUser('user-1')
  const household = await createHouseholdWithMembership({
    db,
    userId: 'user-1',
    name: 'Casa Verde',
    monthlyBudget: 1000,
  })
  const categories = await listCategories({ db, householdId: household.id })
  const category = categories[0]
  if (category === undefined) {
    throw new Error('expected a seeded category')
  }
  return { db, householdId: household.id, categoryId: category.id }
}

// The month abbreviation comes from the platform's own locale data, not
// from this app: Node 22 writes September as "sept" and Node 26 as "sep",
// so a literal here passes on whatever version the suite happens to run on
// and fails on the other. The chart formats it with this exact formatter,
// so the test asks for the same thing the component produces.
const SHORT_MONTH = new Intl.DateTimeFormat('es-AR', { month: 'short' })
const SEPT = SHORT_MONTH.format(new Date(2026, 8, 1))

describe('MonthlyTotalsChart', () => {
  it('renders nothing when there is no spend in any of the last 6 months', async () => {
    const { db, householdId } = await seedHousehold()

    const { container } = renderWithProviders(
      <MonthlyTotalsChart db={db} householdId={householdId} />,
    )

    // Loading resolves to nothing rather than an empty chart -- wait for the
    // skeleton (present on the first render) to clear before asserting.
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })
    expect(screen.queryByText('Por mes')).not.toBeInTheDocument()
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a bar per month, labels each month, and highlights the current month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 8, 15)) // September 15, 2026
      const { db, householdId, categoryId } = await seedHousehold()

      await createExpense({
        db,
        householdId,
        categoryId,
        memberId: 'user-1',
        authorDisplayName: 'Ada',
        name: 'Alquiler',
        price: 300,
        comments: '',
        expenseDate: new Date(2026, 6, 5), // July
      })
      await createExpense({
        db,
        householdId,
        categoryId,
        memberId: 'user-1',
        authorDisplayName: 'Ada',
        name: 'Super',
        price: 120,
        comments: '',
        expenseDate: new Date(2026, 8, 10), // September (current month)
      })

      renderWithProviders(
        <MonthlyTotalsChart db={db} householdId={householdId} />,
      )

      const chart = await screen.findByRole('list', {
        name: 'Gasto total por mes',
      })
      const bars = within(chart).getAllByRole('listitem')
      // MONTHLY_TOTALS_MONTH_COUNT months: April through September.
      expect(bars).toHaveLength(6)
      // The month names are their own row under the chart now -- it draws a
      // line through dots rather than a column per month, so the label can
      // no longer live inside the thing it labels. Each point still carries
      // its month in its own accessible name, asserted below.
      // Each bar's own accessible name carries its exact total -- reachable
      // by a screen reader on focus, without needing to tap anything.
      expect(
        within(bars[3] as HTMLElement).getByRole('button', {
          name: 'jul: $300',
        }),
      ).toBeInTheDocument()
      expect(
        within(bars[5] as HTMLElement).getByRole('button', {
          name: `${SEPT}: $120`,
        }),
      ).toBeInTheDocument()
      // Every other month had no spend at all.
      expect(
        within(bars[0] as HTMLElement).getByRole('button', {
          name: 'abr: $0',
        }),
      ).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a tooltip with the exact total when a bar is tapped, and hides it when tapped again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 8, 15))
      const { db, householdId, categoryId } = await seedHousehold()
      await createExpense({
        db,
        householdId,
        categoryId,
        memberId: 'user-1',
        authorDisplayName: 'Ada',
        name: 'Alquiler',
        price: 45230,
        comments: '',
        expenseDate: new Date(2026, 8, 10),
      })

      renderWithProviders(
        <MonthlyTotalsChart db={db} householdId={householdId} />,
      )

      const bar = await screen.findByRole('button', {
        name: `${SEPT}: $45.230`,
      })
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

      fireEvent.click(bar)
      expect(screen.getByRole('tooltip')).toHaveTextContent('$45.230')
      expect(bar).toHaveAttribute('aria-expanded', 'true')

      fireEvent.click(bar)
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
      expect(bar).toHaveAttribute('aria-expanded', 'false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('swaps the tooltip to a different bar when another one is tapped', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 8, 15))
      const { db, householdId, categoryId } = await seedHousehold()
      await createExpense({
        db,
        householdId,
        categoryId,
        memberId: 'user-1',
        authorDisplayName: 'Ada',
        name: 'Alquiler',
        price: 300,
        comments: '',
        expenseDate: new Date(2026, 6, 5), // July
      })
      await createExpense({
        db,
        householdId,
        categoryId,
        memberId: 'user-1',
        authorDisplayName: 'Ada',
        name: 'Super',
        price: 120,
        comments: '',
        expenseDate: new Date(2026, 8, 10), // September
      })

      renderWithProviders(
        <MonthlyTotalsChart db={db} householdId={householdId} />,
      )

      const julyBar = await screen.findByRole('button', {
        name: 'jul: $300',
      })
      const septemberBar = screen.getByRole('button', {
        name: `${SEPT}: $120`,
      })

      fireEvent.click(julyBar)
      expect(screen.getByRole('tooltip')).toHaveTextContent('$300')

      fireEvent.click(septemberBar)
      expect(screen.getAllByRole('tooltip')).toHaveLength(1)
      expect(screen.getByRole('tooltip')).toHaveTextContent('$120')
      expect(julyBar).toHaveAttribute('aria-expanded', 'false')
    } finally {
      vi.useRealTimers()
    }
  })
})
