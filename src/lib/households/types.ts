import type { CardCurrency, Currency } from '@/lib/money'
import type { CardBrand, PaymentMethodKind } from '@/lib/cards/types'
import type { Projection } from '@/lib/proyecciones'
import type { Card, CardPurchase } from '@/lib/cards/types'
import type { Pendiente } from '@/lib/pendientes/types'
import type { Category, Expense } from '@/lib/expenses/types'
import type { ExpenseHistoryCursor } from '@/lib/expenses/history'

export type HouseholdDraft = {
  readonly name: string
  readonly monthlyBudget: number
}

export type Household = {
  readonly id: string
  readonly name: string
  // The figure in force now, and the fallback for a household that has no
  // snapshots yet. Read a *month's* budget with monthlyBudgetFor, never
  // this field directly -- see lib/households/monthlyBudget.
  readonly monthlyBudget: number
  // What the budget was in each month it was set, keyed "2026-09". A month
  // with no entry inherits the last one set before it, so leaving the
  // budget alone carries it forward and changing it never rewrites a month
  // that has already been lived.
  readonly monthlyBudgets: Readonly<Record<string, number>>
  readonly createdAt: Date
}

export type HouseholdMember = {
  readonly householdId: string
  readonly userId: string
  readonly joinedAt: Date
  // Set at creation/join time from the member's own auth profile, and
  // self-editable afterward (see updateMemberDisplayName) -- e.g. to
  // correct a membership created before this field existed. A doc missing
  // it (that older case) parses to a generic fallback rather than an
  // error; see parseHouseholdMemberDocument.
  readonly displayName: string
}

export type HouseholdInvite = {
  readonly householdId: string
  readonly token: string
  readonly createdAt: Date
}

export type HouseholdsDb = {
  createHouseholdAndMembership(input: {
    readonly userId: string
    readonly name: string
    readonly monthlyBudget: number
    readonly displayName: string
  }): Promise<{ household: Household; member: HouseholdMember }>
  getHousehold(householdId: string): Promise<Household>
  listMembers(householdId: string): Promise<readonly HouseholdMember[]>
  getMembership(userId: string): Promise<HouseholdMember | null>
  // monthlyBudgets is the whole map, recomputed by the caller with the
  // edited month written in -- see withMonthlyBudgetFor. Sent wholesale
  // because it lives on the household document; the edited month is never
  // merged in by the adapter.
  updateMonthlyBudget(input: {
    readonly householdId: string
    readonly monthlyBudget: number
    readonly monthlyBudgets: Readonly<Record<string, number>>
  }): Promise<Household>
  updateHousehold(input: {
    readonly householdId: string
    readonly name: string
    readonly monthlyBudget: number
    readonly monthlyBudgets: Readonly<Record<string, number>>
  }): Promise<Household>
  getOrCreateInvite(input: {
    readonly householdId: string
  }): Promise<HouseholdInvite>
  joinHousehold(input: {
    readonly userId: string
    readonly token: string
    readonly displayName: string
  }): Promise<HouseholdMember>
  leaveHousehold(input: { readonly userId: string }): Promise<void>
  // Self-only: the caller can only ever update their own membership doc
  // (enforced by the userId being the caller's own auth uid at the rules
  // level too, not just here).
  updateMemberDisplayName(input: {
    readonly householdId: string
    readonly userId: string
    readonly displayName: string
  }): Promise<HouseholdMember>
  listCategories(householdId: string): Promise<readonly Category[]>
  findOrCreateCategory(input: {
    readonly householdId: string
    readonly name: string
  }): Promise<Category>
  // Color is the one part of a Category that changes in place: a doc's id is
  // derived from its name, so a color swap is a plain field update while a
  // rename is a create-repoint-delete (see renameCategory).
  updateCategoryColor(input: {
    readonly householdId: string
    readonly categoryId: string
    readonly color: string
  }): Promise<Category>
  // The category's own ceiling inside the monthly budget. Zero clears it.
  // A plain field update for the same reason color is: the doc id is
  // derived from the name, and this does not touch the name.
  updateCategoryBudget(input: {
    readonly householdId: string
    readonly categoryId: string
    readonly monthlyBudget: number
    readonly monthlyBudgetUsd?: number
  }): Promise<Category>
  // Creates a doc at the new name's id (carrying over color and createdAt),
  // repoints every referencing Expense and Pendiente, then deletes the old doc.
  // Rejects -- writing nothing -- when the new name already belongs to another
  // category; that case is a merge, not a rename.
  renameCategory(input: {
    readonly householdId: string
    readonly categoryId: string
    readonly name: string
  }): Promise<Category>
  // Refuses while any Expense or Pendiente still points at the category, so
  // deleting can never orphan a reference.
  deleteCategory(input: {
    readonly householdId: string
    readonly categoryId: string
  }): Promise<void>
  // Repoints everything from the source onto an existing survivor and deletes
  // the source. The survivor's own name and color are left alone.
  mergeCategories(input: {
    readonly householdId: string
    readonly sourceCategoryId: string
    readonly survivorCategoryId: string
  }): Promise<void>
  createExpense(input: {
    readonly householdId: string
    readonly categoryId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly name: string
    readonly price: number
    readonly comments: string
    readonly expenseDate: Date
    // Pesos when omitted. A dollar amount is recorded but never counted --
    // see lib/money/currency.
    readonly currency?: Currency
    // Which of the household's own payment methods it was paid with.
    // Omitted for cash, which every household has without creating it.
    readonly paymentMethodId?: string | null
  }): Promise<Expense>
  listExpensesInMonth(input: {
    readonly householdId: string
    readonly monthStart: Date
    readonly monthEnd: Date
  }): Promise<readonly Expense[]>
  // Every expense the household has, newest first, in one query.
  //
  // Only the search uses it. Walking the paged history instead meant a
  // round trip per fifteen rows, each waiting on the one before it -- on a
  // phone that is seconds before the first result appears. A household's
  // whole history is a few hundred rows; that is one query, not a walk.
  listAllExpenses(input: {
    readonly householdId: string
  }): Promise<readonly Expense[]>
  listRecentExpenses(input: {
    readonly householdId: string
    readonly limit: number
  }): Promise<readonly Expense[]>
  // All-time history, newest first, paginated in fixed-size pages of
  // EXPENSE_HISTORY_PAGE_SIZE rows regardless of what calendar month(s)
  // they fall in. `after` is the cursor -- omit it for the first page, then
  // pass back the `nextCursor` of the previous page. `nextCursor` is null
  // once there is nothing older left.
  listExpenseHistoryPage(input: {
    readonly householdId: string
    readonly after?: ExpenseHistoryCursor
  }): Promise<{
    readonly expenses: readonly Expense[]
    readonly nextCursor: ExpenseHistoryCursor | null
  }>
  getExpense(input: {
    readonly householdId: string
    readonly expenseId: string
  }): Promise<Expense | null>
  updateExpense(input: {
    readonly householdId: string
    readonly expenseId: string
    readonly categoryId: string
    readonly name: string
    readonly price: number
    readonly comments: string
    readonly expenseDate: Date
    readonly memberId: string
    readonly authorDisplayName: string
    readonly isService: boolean
    // Both correctable after the fact: the method a gasto was paid with and
    // the currency it is in are picked at the moment it is logged, which is
    // exactly when they are easiest to get wrong.
    readonly currency: Currency
    readonly paymentMethodId: string | null
  }): Promise<Expense>
  deleteExpense(input: {
    readonly householdId: string
    readonly expenseId: string
  }): Promise<void>
  createPendiente(input: {
    readonly householdId: string
    readonly categoryId: string
    readonly name: string
    readonly dueDate: Date
    readonly expectedAmount: number | null
    readonly recurring?: boolean
    readonly autoDebit?: boolean
    // What it is normally paid with; null or absent for cash.
    readonly paymentMethodId?: string | null
    // Pesos unless it says otherwise. A dollar bill is recorded and shown
    // in dollars but never counted against the peso budget, the same way a
    // dollar gasto is -- see lib/money/currency.
    readonly currency?: Currency
    // The figure came from last month and nobody has checked it. Only
    // "Pasar recurrentes" sets this -- see Pendiente.amountCarried.
    readonly amountCarried?: boolean
  }): Promise<Pendiente>
  getPendiente(input: {
    readonly householdId: string
    readonly pendienteId: string
  }): Promise<Pendiente | null>
  listPendientes(input: {
    readonly householdId: string
  }): Promise<readonly Pendiente[]>
  // Paid Pendientes are otherwise invisible once marked paid -- listPendientes
  // only ever returns status == 'pending'. This is the one place a paid
  // Pendiente can still be found, scoped by when it was paid (paidAt) rather
  // than its due date, since paying it doesn't change when it was due.
  listPaidPendientesDueInMonth(input: {
    readonly householdId: string
    readonly monthStart: Date
    readonly monthEnd: Date
  }): Promise<readonly Pendiente[]>
  updatePendiente(input: {
    readonly householdId: string
    readonly pendienteId: string
    readonly categoryId: string
    readonly name: string
    readonly dueDate: Date
    readonly expectedAmount: number | null
    readonly recurring: boolean
    readonly autoDebit: boolean
    readonly paymentMethodId: string | null
    readonly currency: Currency
    // Whether the figure is still last month's guess. See
    // Pendiente.amountCarried.
    readonly amountCarried?: boolean
  }): Promise<Pendiente>
  // Recurrence on its own, and the only write a *paid* Pendiente accepts
  // besides being unpaid again: what these two decide -- whether this bill
  // comes back next month -- is still ahead even once this month's copy is
  // settled. Deliberately not folded into updatePendiente, which keeps a
  // paid Pendiente's name, amount and due date frozen.
  setPendienteRecurrence(input: {
    readonly householdId: string
    readonly pendienteId: string
    readonly recurring: boolean
    readonly autoDebit: boolean
  }): Promise<Pendiente>
  deletePendiente(input: {
    readonly householdId: string
    readonly pendienteId: string
  }): Promise<void>
  markPendientePaid(input: {
    readonly householdId: string
    readonly pendienteId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly finalAmount: number
    readonly paymentDate: Date
    // What paid it, when it was one of the methods the household wrote
    // down. Null for cash. Never a credit method: that one settles next
    // month and goes through markPendientePaidWithCard instead.
    readonly paymentMethodId?: string | null
  }): Promise<{
    pendiente: Pendiente
    expense: Expense
  }>
  // Handing over part of what a bill asks for. One transaction, all or
  // nothing: it writes an ordinary Expense for the money that left and
  // adds it to the bill\'s running total (paid_so_far,
  // partial_expense_ids) while the bill stays pending, owing the rest.
  // Never a Resumen, and never a credit method -- a part-payment is money
  // that leaves now.
  payPendientePartially(input: {
    readonly householdId: string
    readonly pendienteId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly amount: number
    readonly paymentDate: Date
    readonly paymentMethodId?: string | null
  }): Promise<{
    pendiente: Pendiente
    expense: Expense
  }>
  // Reverses the last payPendientePartially: deletes the Expense it wrote
  // and takes its amount back off paid_so_far.
  undoLastPartialPayment(input: {
    readonly householdId: string
    readonly pendienteId: string
  }): Promise<Pendiente>
  // Paying a bill with a credit card. One transaction, all or nothing: it
  // books a CardPurchase on that card, lands its cuotas in the card's
  // Resúmenes, and marks the bill paid through paid_purchase_id -- with no
  // Expense anywhere, because no money left this month. It arrives when
  // that Resumen is paid, like every other consumo.
  markPendientePaidWithCard(input: {
    readonly householdId: string
    readonly pendienteId: string
    readonly cardId: string
    readonly resumenCategoryId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly finalAmount: number
    readonly cuotas: number
    readonly paymentDate: Date
    readonly currency: Currency
    readonly resumenShift: number
  }): Promise<{
    pendiente: Pendiente
    purchase: CardPurchase
  }>
  // Reverses markPendientePaid, markPendientePaidWithCard or
  // markResumenPaid: restores status to 'pending' and deletes whatever that
  // payment created -- every Expense, or the CardPurchase and its cuotas (a
  // Resumen's also unlock its purchases).
  unmarkPendientePaid(input: {
    readonly householdId: string
    readonly pendienteId: string
  }): Promise<Pendiente>
  // One transaction, all or nothing: writes one Expense per cuota of the
  // Resumen in tarjetaCategoryId (subcategory = the purchase's category name)
  // plus the ajuste when amountPaid differs from the total (see
  // resumenPayment), marks the Resumen paid, and locks each of its purchases
  // (CardPurchase.paidResumenIds). Rejects with PendienteNotFoundError,
  // ResumenAlreadyPaidError or ResumenNotYetPayableError.
  markResumenPaid(input: {
    readonly householdId: string
    readonly resumenId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly amountPaid: number
    readonly paymentDate: Date
    readonly tarjetaCategoryId: string
    // The Resumen's own currency, stamped on every Expense the payment
    // creates. A dollar Resumen settles in dollars, and those expenses are
    // recorded without ever reaching the budget.
    readonly currency: Currency
  }): Promise<{
    readonly pendiente: Pendiente
    readonly expenses: readonly Expense[]
  }>
  // The household's hand edits to one month's projection. Null when nobody
  // has touched that month yet -- which is the common case, and is not an
  // error.
  getProjection(input: {
    readonly householdId: string
    readonly monthStart: Date
  }): Promise<Projection | null>
  // Writes the whole set of edits for the month, creating the document the
  // first time. Last write wins: two members editing the same month at once
  // is a thing that can happen, and the alternative -- merging two
  // scratchpads field by field -- would produce a scenario neither of them
  // built.
  saveProjection(input: {
    readonly householdId: string
    readonly monthStart: Date
    readonly excluded: readonly string[]
    readonly overrides: Readonly<Record<string, string>>
  }): Promise<Projection>
  listCards(input: { readonly householdId: string }): Promise<readonly Card[]>
  createCard(input: {
    readonly householdId: string
    readonly name: string
    readonly kind: PaymentMethodKind
    readonly currency: CardCurrency
    readonly brand: CardBrand
  }): Promise<Card>
  // Everything a card's own edit form can change, in one write -- one form
  // with one "Guardar" means one call. Renaming also renames every Resumen
  // of the card, whatever its status; expenses a payment already saved keep
  // the name they were saved with.
  updateCard(input: {
    readonly householdId: string
    readonly cardId: string
    readonly name: string
    readonly kind: PaymentMethodKind
    readonly currency: CardCurrency
    readonly brand: CardBrand
  }): Promise<Card>
  // The card's cierres, on their own. Deliberately not part of updateCard:
  // the form that renames a method knows nothing about them, and sending
  // the whole card back would wipe them every time somebody fixed a typo.
  setCardClosings(input: {
    readonly householdId: string
    readonly cardId: string
    readonly closings: Readonly<Record<string, number>>
  }): Promise<Card>
  // Only a card nothing points at. Rejects with CardInUseError when it has
  // any purchase or any Resumen, since deleting it would leave those with a
  // card id that resolves to nothing.
  deleteCard(input: {
    readonly householdId: string
    readonly cardId: string
  }): Promise<void>
  // One batch: the card's name and the name of every Resumen of the card,
  // whatever its status. Rejects with CardNotFoundError for a card outside
  // the household.
  renameCard(input: {
    readonly householdId: string
    readonly cardId: string
    readonly name: string
  }): Promise<Card>
  // Only the card itself: expenses a past Resumen already wrote keep the
  // currency stamped on them, so this changes what the card means from here
  // on and never rewrites what was already settled.
  updateCardCurrency(input: {
    readonly householdId: string
    readonly cardId: string
    readonly currency: CardCurrency
  }): Promise<Card>
  // One transaction: writes the purchase and adds each of its cuotas to the
  // card's Resumen of that month (a Pendiente with id resumenIdFor, created
  // in resumenCategoryId if missing). Rejects -- writing nothing -- with
  // ResumenAlreadyPaidError when any of those Resúmenes is already paid.
  createCardPurchase(input: {
    readonly householdId: string
    readonly cardId: string
    readonly categoryId: string
    readonly resumenCategoryId: string
    readonly memberId: string
    readonly authorDisplayName: string
    readonly name: string
    readonly total: number
    readonly cuotas: number
    readonly purchaseDate: Date
    readonly comments: string
    // The purchase's currency, which also picks which of the card's
    // Resúmenes of each month its cuotas land in -- see resumenIdFor.
    readonly currency: Currency
    // Resúmenes skipped because the card had already closed; see
    // lib/cards/closing.ts.
    readonly resumenShift: number
  }): Promise<CardPurchase>
  // One transaction: rewrites the purchase and moves its cuotas between
  // Resúmenes (see resumenChanges), creating a missing one in
  // resumenCategoryId and deleting one left with no purchase. Rejects --
  // writing nothing -- with CardPurchaseNotFoundError, CardNotFoundError, or
  // ResumenAlreadyPaidError when any Resumen it is in before or after is paid.
  // Firestore rules deny reading a purchase outside the caller's household,
  // so there an outsider gets CardPurchaseNotFoundError rather than the
  // memory adapter's HouseholdAccessDeniedError.
  updateCardPurchase(input: {
    readonly householdId: string
    readonly purchaseId: string
    readonly cardId: string
    readonly categoryId: string
    readonly resumenCategoryId: string
    readonly name: string
    readonly total: number
    readonly cuotas: number
    readonly purchaseDate: Date
    readonly comments: string
    readonly currency: Currency
    // Resúmenes skipped because the card had already closed; see
    // lib/cards/closing.ts.
    readonly resumenShift: number
  }): Promise<CardPurchase>
  // Moves a consumo's cuotas from where they actually are to where the
  // consumo itself says they go, without changing the consumo. For a while
  // the Firestore adapter wrote the two out of step, and an ordinary edit
  // cannot undo it: an edit works out where the cuotas are from the
  // document, which is the half that is right. actualShift is where they
  // really are, read off the Resúmenes that list it -- see
  // lib/cards/repair.ts. Same rejections as updateCardPurchase.
  repairCardPurchasePlacement(input: {
    readonly householdId: string
    readonly purchaseId: string
    readonly cardId: string
    readonly resumenCategoryId: string
    readonly actualShift: number
    // Where the day it was bought puts it, against the card's cierre.
    // Usually what the consumo already says, and then only its cuotas
    // move; when the consumo itself is in the wrong Resumen, this is the
    // right one and the consumo is rewritten to say so.
    readonly correctShift: number
  }): Promise<CardPurchase>
  // Same transaction and rejections as updateCardPurchase, with no cuotas
  // after.
  deleteCardPurchase(input: {
    readonly householdId: string
    readonly purchaseId: string
  }): Promise<void>
  listCardPurchasesInMonth(input: {
    readonly householdId: string
    readonly monthStart: Date
    readonly monthEnd: Date
  }): Promise<readonly CardPurchase[]>
  // In purchaseIds order. An id with no purchase of this household behind it
  // (missing, or another household's -- rules deny reading those) is
  // skipped rather than failing the whole Resumen -- in Firestore that also
  // means a caller outside the household gets an empty list.
  getCardPurchases(input: {
    readonly householdId: string
    readonly purchaseIds: readonly string[]
  }): Promise<readonly CardPurchase[]>
}
