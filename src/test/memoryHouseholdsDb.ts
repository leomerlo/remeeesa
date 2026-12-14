import { DEFAULT_CURRENCY } from '@/lib/money'
import type { Currency } from '@/lib/money'
import {
  PendienteAlreadyPaidError,
  PendienteNotFoundError,
  PendienteNotPaidError,
  PendienteNotPartlyPaidError,
} from '@/lib/pendientes/pendientes'
import type { Pendiente } from '@/lib/pendientes/types'
import type { Card, CardPurchase } from '@/lib/cards/types'
import { projectionIdFor } from '@/lib/proyecciones'
import type { Projection } from '@/lib/proyecciones'
import {
  applyResumenChange,
  cuotasOf,
  resumenChanges,
  resumenIdFor,
  resumenNameFor,
} from '@/lib/cards/cuotas'
import {
  CardInUseError,
  CardNotFoundError,
  CardPurchaseLockedError,
  CardPurchaseNotFoundError,
  RESUMEN_DUE_DAY,
  ResumenAlreadyPaidError,
  resumenMonthStart,
  resumenPayment,
} from '@/lib/cards/purchases'
import { nextCategoryColor } from '@/lib/expenses/categoryColor'
import {
  CategoryInUseError,
  CategoryNameTakenError,
  CategoryNotFoundError,
} from '@/lib/expenses/categoryManagement'
import { categoryDocumentId, defaultCategoryRecords } from '@/lib/expenses/seed'
import { monthKey } from '@/lib/households/monthlyBudget'
import {
  parseCategoryBudget,
  parseCategoryColor,
  parseCategoryName,
} from '@/lib/expenses/validate'
import { ExpenseNotFoundError } from '@/lib/expenses/expenses'
import { buildExpenseHistoryPage } from '@/lib/expenses/history'
import type { Category, Expense } from '@/lib/expenses/types'
import {
  AlreadyInHouseholdError,
  HouseholdAccessDeniedError,
  InviteNotFoundError,
} from '@/lib/households/households'
import type {
  Household,
  HouseholdInvite,
  HouseholdMember,
  HouseholdsDb,
} from '@/lib/households/types'

type HouseholdRecord = {
  name: string
  monthlyBudget: number
  monthlyBudgets: Readonly<Record<string, number>>
  createdAt: Date
}

type MembershipRecord = {
  householdId: string
  joinedAt: Date
  displayName: string
}

type InviteRecord = {
  householdId: string
  createdAt: Date
}

type MemoryState = {
  households: Map<string, HouseholdRecord>
  members: Map<string, MembershipRecord>
  invites: Map<string, InviteRecord>
  categories: Map<string, Category>
  expenses: Map<string, Expense>
  pendientes: Map<string, Pendiente>
  cards: Map<string, Card>
  cardPurchases: Map<string, CardPurchase>
  projections: Map<string, Projection>
}

function toHousehold(id: string, record: HouseholdRecord): Household {
  return {
    id,
    name: record.name,
    monthlyBudget: record.monthlyBudget,
    monthlyBudgets: record.monthlyBudgets,
    createdAt: record.createdAt,
  }
}

function ownCategory(
  state: MemoryState,
  input: { readonly householdId: string; readonly categoryId: string },
): Category {
  const category = state.categories.get(input.categoryId)
  if (category === undefined || category.householdId !== input.householdId) {
    throw new CategoryNotFoundError()
  }
  return category
}

// Every place a category id can be stored. Rename and merge both move
// references wholesale, and delete refuses while any of them exist, so the two
// collections are walked from one helper each -- missing one would silently
// orphan Pendientes, which is exactly the bug the delete guard exists to prevent.
function repointReferences(
  state: MemoryState,
  fromCategoryId: string,
  toCategoryId: string,
): void {
  for (const [id, expense] of state.expenses) {
    if (expense.categoryId === fromCategoryId) {
      state.expenses.set(id, { ...expense, categoryId: toCategoryId })
    }
  }
  for (const [id, pendiente] of state.pendientes) {
    if (pendiente.categoryId === fromCategoryId) {
      state.pendientes.set(id, { ...pendiente, categoryId: toCategoryId })
    }
  }
  for (const [id, purchase] of state.cardPurchases) {
    if (purchase.categoryId === fromCategoryId) {
      state.cardPurchases.set(id, { ...purchase, categoryId: toCategoryId })
    }
  }
}

function assertNoReferences(state: MemoryState, categoryId: string): void {
  for (const expense of state.expenses.values()) {
    if (expense.categoryId === categoryId) {
      throw new CategoryInUseError()
    }
  }
  // Paid Pendientes count too: they keep pointing at the category forever, so
  // dropping it would leave the Histórico with unlabelled rows.
  for (const pendiente of state.pendientes.values()) {
    if (pendiente.categoryId === categoryId) {
      throw new CategoryInUseError()
    }
  }
  for (const purchase of state.cardPurchases.values()) {
    if (purchase.categoryId === categoryId) {
      throw new CategoryInUseError()
    }
  }
}

function assertMemberOf(
  state: MemoryState,
  userId: string,
  householdId: string,
): void {
  const membership = state.members.get(userId)
  if (membership === undefined || membership.householdId !== householdId) {
    throw new HouseholdAccessDeniedError()
  }
}

function ownPurchase(
  state: MemoryState,
  householdId: string,
  purchaseId: string,
): CardPurchase {
  const purchase = state.cardPurchases.get(purchaseId)
  if (purchase?.householdId !== householdId) {
    throw new CardPurchaseNotFoundError()
  }
  return purchase
}

// Only edit and delete go through here: a purchase with a cuota in a paid
// Resumen is frozen.
function ownUnlockedPurchase(
  state: MemoryState,
  householdId: string,
  purchaseId: string,
): CardPurchase {
  const purchase = ownPurchase(state, householdId, purchaseId)
  if (purchase.paidResumenIds.length > 0) {
    throw new CardPurchaseLockedError()
  }
  return purchase
}

// The edit/delete transaction's Resumen side: every Resumen is checked and
// built before any is written, so a paid one leaves the store untouched.
function moveCuotas(
  state: MemoryState,
  before: CardPurchase,
  after: CardPurchase | null,
  newResumen: (
    monthStart: Date,
    cents: number,
    currency: Currency,
  ) => Pendiente,
): void {
  const writes = resumenChanges(before, after).map((change) => {
    const existing = state.pendientes.get(change.id)
    if (existing?.status === 'paid') {
      throw new ResumenAlreadyPaidError(existing.name, change.monthStart)
    }
    if (existing === undefined) {
      return change.holdsPurchase
        ? newResumen(change.monthStart, change.cents, change.currency)
        : { id: change.id, delete: true as const }
    }
    const next = applyResumenChange(existing, change, before.id)
    return next === null
      ? { id: change.id, delete: true as const }
      : { ...existing, ...next }
  })
  for (const write of writes) {
    if ('delete' in write) {
      state.pendientes.delete(write.id)
    } else {
      state.pendientes.set(write.id, write)
    }
  }
}

// Where a new purchase's cuotas land: one Resumen per month it reaches,
// created if the card has none for that month yet. Every Resumen is built
// before any is written, mirroring the real adapter's all-or-nothing
// transaction -- so a paid one leaves the store untouched.
function landCuotas(input: {
  readonly state: MemoryState
  readonly purchase: CardPurchase
  readonly cardName: string
  readonly resumenCategoryId: string
  readonly createdAt: Date
}): readonly Pendiente[] {
  const { state, purchase } = input
  return cuotasOf(purchase).map((cuota): Pendiente => {
    const id = resumenIdFor(
      purchase.cardId,
      cuota.monthStart,
      purchase.currency,
    )
    const existing = state.pendientes.get(id)
    if (existing?.status === 'paid') {
      throw new ResumenAlreadyPaidError(input.cardName, cuota.monthStart)
    }
    if (existing !== undefined) {
      return {
        ...existing,
        estimatedAmount:
          Math.round(((existing.estimatedAmount ?? 0) + cuota.amount) * 100) /
          100,
        purchaseIds: [...(existing.purchaseIds ?? []), purchase.id],
      }
    }
    return {
      id,
      householdId: purchase.householdId,
      categoryId: input.resumenCategoryId,
      name: resumenNameFor(input.cardName, purchase.currency),
      dueDate: new Date(
        cuota.monthStart.getFullYear(),
        cuota.monthStart.getMonth(),
        RESUMEN_DUE_DAY,
      ),
      // Null, not the estimate: a Resumen owes nothing until the statement
      // arrives and somebody loads what it says.
      expectedAmount: null,
      estimatedAmount: cuota.amount,
      recurring: false,
      autoDebit: false,
      status: 'pending',
      paidExpenseId: null,
      paidAt: null,
      createdAt: input.createdAt,
      cardId: purchase.cardId,
      currency: purchase.currency,
      purchaseIds: [purchase.id],
    }
  })
}

function dbForUser(state: MemoryState, userId: string): HouseholdsDb {
  return {
    async createHouseholdAndMembership(input) {
      if (input.userId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      if (state.members.has(input.userId)) {
        throw new AlreadyInHouseholdError()
      }
      const createdAt = new Date()
      const householdId = crypto.randomUUID()
      const household: Household = {
        id: householdId,
        name: input.name,
        monthlyBudget: input.monthlyBudget,
        monthlyBudgets: { [monthKey(createdAt)]: input.monthlyBudget },
        createdAt,
      }
      const member: HouseholdMember = {
        householdId,
        userId: input.userId,
        joinedAt: createdAt,
        displayName: input.displayName,
      }
      state.households.set(householdId, {
        name: household.name,
        monthlyBudget: household.monthlyBudget,
        monthlyBudgets: household.monthlyBudgets,
        createdAt: household.createdAt,
      })
      state.members.set(input.userId, {
        householdId,
        joinedAt: member.joinedAt,
        displayName: member.displayName,
      })
      for (const category of defaultCategoryRecords({
        householdId,
        createdAt,
      })) {
        state.categories.set(category.id, category)
      }
      return { household, member }
    },
    async getHousehold(householdId) {
      assertMemberOf(state, userId, householdId)
      const record = state.households.get(householdId)
      if (record === undefined) {
        throw new Error('Household not found')
      }
      return toHousehold(householdId, record)
    },
    async listMembers(householdId) {
      assertMemberOf(state, userId, householdId)
      const members: HouseholdMember[] = []
      for (const [memberUserId, membership] of state.members) {
        if (membership.householdId === householdId) {
          members.push({
            householdId: membership.householdId,
            userId: memberUserId,
            joinedAt: membership.joinedAt,
            displayName: membership.displayName,
          })
        }
      }
      return members
    },
    async getMembership(memberUserId) {
      if (memberUserId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const membership = state.members.get(memberUserId)
      if (membership === undefined) {
        return null
      }
      return {
        householdId: membership.householdId,
        userId: memberUserId,
        joinedAt: membership.joinedAt,
        displayName: membership.displayName,
      }
    },
    async updateMonthlyBudget(input) {
      assertMemberOf(state, userId, input.householdId)
      const record = state.households.get(input.householdId)
      if (record === undefined) {
        throw new Error('Household not found')
      }
      const updated: Household = {
        id: input.householdId,
        name: record.name,
        monthlyBudget: input.monthlyBudget,
        monthlyBudgets: input.monthlyBudgets,
        createdAt: record.createdAt,
      }
      state.households.set(input.householdId, {
        name: updated.name,
        monthlyBudget: updated.monthlyBudget,
        monthlyBudgets: updated.monthlyBudgets,
        createdAt: updated.createdAt,
      })
      return updated
    },
    async updateHousehold(input) {
      assertMemberOf(state, userId, input.householdId)
      const record = state.households.get(input.householdId)
      if (record === undefined) {
        throw new Error('Household not found')
      }
      const updated: Household = {
        id: input.householdId,
        name: input.name,
        monthlyBudget: input.monthlyBudget,
        monthlyBudgets: input.monthlyBudgets,
        createdAt: record.createdAt,
      }
      state.households.set(input.householdId, {
        name: updated.name,
        monthlyBudget: updated.monthlyBudget,
        monthlyBudgets: updated.monthlyBudgets,
        createdAt: updated.createdAt,
      })
      return updated
    },
    async getOrCreateInvite(input) {
      assertMemberOf(state, userId, input.householdId)
      for (const [token, record] of state.invites) {
        if (record.householdId === input.householdId) {
          return {
            householdId: record.householdId,
            token,
            createdAt: record.createdAt,
          }
        }
      }
      const createdAt = new Date()
      const token = crypto.randomUUID()
      const invite: HouseholdInvite = {
        householdId: input.householdId,
        token,
        createdAt,
      }
      state.invites.set(token, {
        householdId: invite.householdId,
        createdAt: invite.createdAt,
      })
      return invite
    },
    async joinHousehold(input) {
      if (input.userId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const invite = state.invites.get(input.token)
      if (invite === undefined) {
        throw new InviteNotFoundError()
      }
      const existing = state.members.get(input.userId)
      if (existing !== undefined) {
        if (existing.householdId === invite.householdId) {
          return {
            householdId: existing.householdId,
            userId: input.userId,
            joinedAt: existing.joinedAt,
            displayName: existing.displayName,
          }
        }
        throw new AlreadyInHouseholdError()
      }
      const joinedAt = new Date()
      state.members.set(input.userId, {
        householdId: invite.householdId,
        joinedAt,
        displayName: input.displayName,
      })
      return {
        householdId: invite.householdId,
        userId: input.userId,
        joinedAt,
        displayName: input.displayName,
      }
    },
    async leaveHousehold(input) {
      if (input.userId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      state.members.delete(input.userId)
    },
    async updateMemberDisplayName(input) {
      if (input.userId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const existing = state.members.get(input.userId)
      if (existing === undefined) {
        throw new Error('No se encontró la membresía')
      }
      state.members.set(input.userId, {
        ...existing,
        displayName: input.displayName,
      })
      return {
        householdId: existing.householdId,
        userId: input.userId,
        joinedAt: existing.joinedAt,
        displayName: input.displayName,
      }
    },
    async listCategories(householdId) {
      assertMemberOf(state, userId, householdId)
      const categories: Category[] = []
      for (const category of state.categories.values()) {
        if (category.householdId === householdId) {
          categories.push(category)
        }
      }
      return categories
    },
    async findOrCreateCategory(input) {
      assertMemberOf(state, userId, input.householdId)
      const id = categoryDocumentId({
        householdId: input.householdId,
        name: input.name,
      })
      const existing = state.categories.get(id)
      if (existing !== undefined) {
        return existing
      }
      const category: Category = {
        id,
        householdId: input.householdId,
        name: input.name,
        color: nextCategoryColor(
          input.name,
          [...state.categories.values()]
            .filter((other) => other.householdId === input.householdId)
            .map((other) => other.color),
        ),
        monthlyBudget: 0,
        createdAt: new Date(),
      }
      state.categories.set(id, category)
      return category
    },
    async updateCategoryColor(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = ownCategory(state, input)
      const updated: Category = {
        ...existing,
        color: parseCategoryColor(input.color),
      }
      state.categories.set(existing.id, updated)
      return updated
    },
    async updateCategoryBudget(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = ownCategory(state, input)
      const updated: Category = {
        ...existing,
        monthlyBudget: parseCategoryBudget(input.monthlyBudget),
        // Left as it was when the caller does not mention it: the peso
        // form can be saved without touching the dollar ceiling.
        ...(input.monthlyBudgetUsd === undefined
          ? {}
          : { monthlyBudgetUsd: parseCategoryBudget(input.monthlyBudgetUsd) }),
      }
      state.categories.set(existing.id, updated)
      return updated
    },
    async renameCategory(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = ownCategory(state, input)
      const name = parseCategoryName(input.name)
      const newId = categoryDocumentId({
        householdId: input.householdId,
        name,
      })
      if (newId !== existing.id && state.categories.has(newId)) {
        throw new CategoryNameTakenError()
      }
      // Renaming to the same id (only the casing or spacing changed) is a
      // plain field update: there is no second doc to move anything to.
      const renamed: Category = { ...existing, id: newId, name }
      state.categories.set(newId, renamed)
      if (newId !== existing.id) {
        repointReferences(state, existing.id, newId)
        state.categories.delete(existing.id)
      }
      return renamed
    },
    async deleteCategory(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = ownCategory(state, input)
      assertNoReferences(state, existing.id)
      state.categories.delete(existing.id)
    },
    async mergeCategories(input) {
      assertMemberOf(state, userId, input.householdId)
      const source = ownCategory(state, {
        householdId: input.householdId,
        categoryId: input.sourceCategoryId,
      })
      const survivor = ownCategory(state, {
        householdId: input.householdId,
        categoryId: input.survivorCategoryId,
      })
      if (source.id === survivor.id) {
        throw new Error('No se puede unir una categoría consigo misma')
      }
      repointReferences(state, source.id, survivor.id)
      state.categories.delete(source.id)
    },
    async createExpense(input) {
      assertMemberOf(state, userId, input.householdId)
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const category = state.categories.get(input.categoryId)
      if (
        category === undefined ||
        category.householdId !== input.householdId
      ) {
        throw new Error('Category not found')
      }
      const expense: Expense = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        categoryId: input.categoryId,
        memberId: input.memberId,
        authorDisplayName: input.authorDisplayName,
        name: input.name,
        price: input.price,
        comments: input.comments,
        expenseDate: input.expenseDate,
        pendienteId: null,
        isService: false,
        subcategory: null,
        currency: input.currency ?? DEFAULT_CURRENCY,
        paymentMethodId: input.paymentMethodId ?? null,
        createdAt: new Date(),
      }
      state.expenses.set(expense.id, expense)
      return expense
    },
    async listExpensesInMonth(input) {
      assertMemberOf(state, userId, input.householdId)
      const monthStart = input.monthStart.getTime()
      const monthEnd = input.monthEnd.getTime()
      const expenses: Expense[] = []
      for (const expense of state.expenses.values()) {
        const expenseTime = expense.expenseDate.getTime()
        if (
          expense.householdId === input.householdId &&
          expenseTime >= monthStart &&
          expenseTime <= monthEnd
        ) {
          expenses.push(expense)
        }
      }
      expenses.sort((left, right) => {
        const dateDiff =
          right.expenseDate.getTime() - left.expenseDate.getTime()
        if (dateDiff !== 0) {
          return dateDiff
        }
        return right.createdAt.getTime() - left.createdAt.getTime()
      })
      return expenses
    },
    async listAllExpenses(input) {
      assertMemberOf(state, userId, input.householdId)
      const expenses: Expense[] = []
      for (const expense of state.expenses.values()) {
        if (expense.householdId === input.householdId) {
          expenses.push(expense)
        }
      }
      expenses.sort((left, right) => {
        const dateDiff =
          right.expenseDate.getTime() - left.expenseDate.getTime()
        if (dateDiff !== 0) {
          return dateDiff
        }
        return right.createdAt.getTime() - left.createdAt.getTime()
      })
      return expenses
    },
    async listRecentExpenses(input) {
      assertMemberOf(state, userId, input.householdId)
      const expenses: Expense[] = []
      for (const expense of state.expenses.values()) {
        if (expense.householdId === input.householdId) {
          expenses.push(expense)
        }
      }
      expenses.sort((left, right) => {
        const dateDiff =
          right.expenseDate.getTime() - left.expenseDate.getTime()
        if (dateDiff !== 0) {
          return dateDiff
        }
        return right.createdAt.getTime() - left.createdAt.getTime()
      })
      return expenses.slice(0, input.limit)
    },
    async listExpenseHistoryPage(input) {
      assertMemberOf(state, userId, input.householdId)
      const after = input.after
      const expenses: Expense[] = []
      for (const expense of state.expenses.values()) {
        if (expense.householdId !== input.householdId) {
          continue
        }
        // Strictly older than the cursor, by the same (expense_date desc,
        // created_at desc) ordering the sort below applies.
        if (
          after !== undefined &&
          !(
            expense.expenseDate.getTime() < after.expenseDate.getTime() ||
            (expense.expenseDate.getTime() === after.expenseDate.getTime() &&
              expense.createdAt.getTime() < after.createdAt.getTime())
          )
        ) {
          continue
        }
        expenses.push(expense)
      }
      expenses.sort((left, right) => {
        const dateDiff =
          right.expenseDate.getTime() - left.expenseDate.getTime()
        if (dateDiff !== 0) {
          return dateDiff
        }
        return right.createdAt.getTime() - left.createdAt.getTime()
      })
      return buildExpenseHistoryPage(expenses)
    },
    async getExpense(input) {
      assertMemberOf(state, userId, input.householdId)
      const expense = state.expenses.get(input.expenseId)
      if (expense === undefined || expense.householdId !== input.householdId) {
        return null
      }
      return expense
    },
    async updateExpense(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.expenses.get(input.expenseId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new ExpenseNotFoundError()
      }
      const category = state.categories.get(input.categoryId)
      if (
        category === undefined ||
        category.householdId !== input.householdId
      ) {
        throw new Error('Category not found')
      }
      const updated: Expense = {
        ...existing,
        categoryId: input.categoryId,
        name: input.name,
        price: input.price,
        comments: input.comments,
        expenseDate: input.expenseDate,
        memberId: input.memberId,
        authorDisplayName: input.authorDisplayName,
        isService: input.isService,
        currency: input.currency,
        paymentMethodId: input.paymentMethodId,
      }
      state.expenses.set(input.expenseId, updated)
      return updated
    },
    async deleteExpense(input) {
      assertMemberOf(state, userId, input.householdId)
      const expense = state.expenses.get(input.expenseId)
      if (expense === undefined || expense.householdId !== input.householdId) {
        throw new ExpenseNotFoundError()
      }
      state.expenses.delete(input.expenseId)
    },
    async getProjection(input) {
      assertMemberOf(state, userId, input.householdId)
      return (
        state.projections.get(
          projectionIdFor(input.householdId, input.monthStart),
        ) ?? null
      )
    },
    async saveProjection(input) {
      assertMemberOf(state, userId, input.householdId)
      const projection: Projection = {
        householdId: input.householdId,
        monthStart: input.monthStart,
        excluded: [...input.excluded],
        overrides: { ...input.overrides },
      }
      state.projections.set(
        projectionIdFor(input.householdId, input.monthStart),
        projection,
      )
      return projection
    },
    async listCards(input) {
      assertMemberOf(state, userId, input.householdId)
      return [...state.cards.values()].filter(
        (card) => card.householdId === input.householdId,
      )
    },
    async createCard(input) {
      assertMemberOf(state, userId, input.householdId)
      const card: Card = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        name: input.name,
        kind: input.kind,
        currency: input.currency,
        brand: input.brand,
        closings: {},
        createdAt: new Date(),
      }
      state.cards.set(card.id, card)
      return card
    },
    async updateCard(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.cards.get(input.cardId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new CardNotFoundError()
      }
      const next: Card = {
        ...existing,
        name: input.name,
        kind: input.kind,
        currency: input.currency,
        brand: input.brand,
      }
      state.cards.set(next.id, next)
      // Every Resumen of the card carries its name, paid ones included --
      // the real adapter renames them in the same batch.
      for (const [id, pendiente] of state.pendientes) {
        if (pendiente.cardId === next.id) {
          state.pendientes.set(id, {
            ...pendiente,
            name: resumenNameFor(next.name, pendiente.currency ?? 'ARS'),
          })
        }
      }
      return next
    },
    async setCardClosings(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.cards.get(input.cardId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new CardNotFoundError()
      }
      const next: Card = { ...existing, closings: { ...input.closings } }
      state.cards.set(next.id, next)
      return next
    },
    async deleteCard(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.cards.get(input.cardId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new CardNotFoundError()
      }
      const used =
        [...state.cardPurchases.values()].some(
          (purchase) => purchase.cardId === input.cardId,
        ) ||
        [...state.pendientes.values()].some(
          (pendiente) => pendiente.cardId === input.cardId,
        )
      if (used) {
        throw new CardInUseError(existing.name)
      }
      state.cards.delete(input.cardId)
    },
    async updateCardCurrency(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.cards.get(input.cardId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new CardNotFoundError()
      }
      const updated: Card = { ...existing, currency: input.currency }
      state.cards.set(existing.id, updated)
      return updated
    },
    async renameCard(input) {
      assertMemberOf(state, userId, input.householdId)
      const card = state.cards.get(input.cardId)
      if (card === undefined || card.householdId !== input.householdId) {
        throw new CardNotFoundError()
      }
      const renamed = { ...card, name: input.name }
      state.cards.set(card.id, renamed)
      for (const pendiente of state.pendientes.values()) {
        if (pendiente.cardId === card.id) {
          state.pendientes.set(pendiente.id, { ...pendiente, name: input.name })
        }
      }
      return renamed
    },
    async listCardPurchasesInMonth(input) {
      assertMemberOf(state, userId, input.householdId)
      return [...state.cardPurchases.values()].filter(
        (purchase) =>
          purchase.householdId === input.householdId &&
          purchase.purchaseDate >= input.monthStart &&
          purchase.purchaseDate <= input.monthEnd,
      )
    },
    async getCardPurchases(input) {
      assertMemberOf(state, userId, input.householdId)
      return input.purchaseIds.flatMap((id) => {
        const purchase = state.cardPurchases.get(id)
        return purchase?.householdId === input.householdId ? [purchase] : []
      })
    },
    async createCardPurchase(input) {
      assertMemberOf(state, userId, input.householdId)
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const card = state.cards.get(input.cardId)
      if (card === undefined || card.householdId !== input.householdId) {
        throw new CardNotFoundError()
      }
      // Mirrors the rules' same-household checks on both category refs.
      for (const categoryId of [input.categoryId, input.resumenCategoryId]) {
        if (
          state.categories.get(categoryId)?.householdId !== input.householdId
        ) {
          throw new Error('Category not found')
        }
      }
      const createdAt = new Date()
      const purchase: CardPurchase = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        cardId: input.cardId,
        categoryId: input.categoryId,
        memberId: input.memberId,
        authorDisplayName: input.authorDisplayName,
        name: input.name,
        total: input.total,
        cuotas: input.cuotas,
        purchaseDate: input.purchaseDate,
        comments: input.comments,
        currency: input.currency,
        resumenShift: input.resumenShift,
        createdAt,
        paidResumenIds: [],
      }
      const resumenes = landCuotas({
        state,
        purchase,
        cardName: card.name,
        resumenCategoryId: input.resumenCategoryId,
        createdAt,
      })
      state.cardPurchases.set(purchase.id, purchase)
      for (const resumen of resumenes) {
        state.pendientes.set(resumen.id, resumen)
      }
      return purchase
    },
    async updateCardPurchase(input) {
      assertMemberOf(state, userId, input.householdId)
      const before = ownUnlockedPurchase(
        state,
        input.householdId,
        input.purchaseId,
      )
      const card = state.cards.get(input.cardId)
      if (card === undefined || card.householdId !== input.householdId) {
        throw new CardNotFoundError()
      }
      for (const categoryId of [input.categoryId, input.resumenCategoryId]) {
        if (
          state.categories.get(categoryId)?.householdId !== input.householdId
        ) {
          throw new Error('Category not found')
        }
      }
      const after: CardPurchase = {
        ...before,
        cardId: input.cardId,
        categoryId: input.categoryId,
        name: input.name,
        total: input.total,
        cuotas: input.cuotas,
        purchaseDate: input.purchaseDate,
        comments: input.comments,
        currency: input.currency,
        resumenShift: input.resumenShift,
      }
      moveCuotas(state, before, after, (monthStart, cents, currency) => ({
        id: resumenIdFor(card.id, monthStart, currency),
        householdId: input.householdId,
        categoryId: input.resumenCategoryId,
        name: resumenNameFor(card.name, currency),
        dueDate: new Date(
          monthStart.getFullYear(),
          monthStart.getMonth(),
          RESUMEN_DUE_DAY,
        ),
        // Null, not the estimate: a Resumen owes nothing until the
        // statement arrives and somebody loads what it says.
        expectedAmount: null,
        estimatedAmount: cents / 100,
        recurring: false,
        autoDebit: false,
        status: 'pending',
        paidExpenseId: null,
        paidAt: null,
        createdAt: new Date(),
        cardId: card.id,
        currency,
        purchaseIds: [before.id],
      }))
      state.cardPurchases.set(after.id, after)
      return after
    },
    async repairCardPurchasePlacement(input) {
      assertMemberOf(state, userId, input.householdId)
      const stored = ownUnlockedPurchase(
        state,
        input.householdId,
        input.purchaseId,
      )
      const card = state.cards.get(input.cardId)
      if (card === undefined || card.householdId !== input.householdId) {
        throw new CardNotFoundError()
      }
      // The consumo does not change: its cuotas move from where they are to
      // where it already says they go. This adapter cannot produce that
      // gap -- it builds the cuotas from the purchase every time -- so the
      // before side has to be told where they are.
      const actual: CardPurchase = {
        ...stored,
        resumenShift: input.actualShift,
      }
      const correct: CardPurchase = {
        ...stored,
        resumenShift: input.correctShift,
      }
      moveCuotas(state, actual, correct, (monthStart, cents, currency) => ({
        id: resumenIdFor(card.id, monthStart, currency),
        householdId: input.householdId,
        categoryId: input.resumenCategoryId,
        name: resumenNameFor(card.name, currency),
        dueDate: new Date(
          monthStart.getFullYear(),
          monthStart.getMonth(),
          RESUMEN_DUE_DAY,
        ),
        expectedAmount: null,
        estimatedAmount: cents / 100,
        recurring: false,
        autoDebit: false,
        status: 'pending',
        paidExpenseId: null,
        paidAt: null,
        createdAt: new Date(),
        cardId: card.id,
        currency,
        purchaseIds: [stored.id],
      }))
      state.cardPurchases.set(correct.id, correct)
      return correct
    },
    async deleteCardPurchase(input) {
      assertMemberOf(state, userId, input.householdId)
      const before = ownUnlockedPurchase(
        state,
        input.householdId,
        input.purchaseId,
      )
      moveCuotas(state, before, null, () => {
        throw new Error('deleting a purchase creates no Resumen')
      })
      state.cardPurchases.delete(before.id)
    },
    async createPendiente(input) {
      assertMemberOf(state, userId, input.householdId)
      const category = state.categories.get(input.categoryId)
      if (
        category === undefined ||
        category.householdId !== input.householdId
      ) {
        throw new Error('Category not found')
      }
      const pendiente: Pendiente = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        categoryId: input.categoryId,
        name: input.name,
        dueDate: input.dueDate,
        expectedAmount: input.expectedAmount,
        recurring: input.recurring ?? false,
        autoDebit: input.autoDebit ?? false,
        paymentMethodId: input.paymentMethodId ?? null,
        currency: input.currency ?? DEFAULT_CURRENCY,
        // Absent unless it is true, which is how the real adapter writes
        // it: a bill somebody typed a figure into carries no such key.
        ...(input.amountCarried === true ? { amountCarried: true } : {}),
        status: 'pending',
        paidExpenseId: null,
        paidAt: null,
        createdAt: new Date(),
      }
      state.pendientes.set(pendiente.id, pendiente)
      return pendiente
    },
    async getPendiente(input) {
      assertMemberOf(state, userId, input.householdId)
      const pendiente = state.pendientes.get(input.pendienteId)
      if (
        pendiente === undefined ||
        pendiente.householdId !== input.householdId
      ) {
        return null
      }
      return pendiente
    },
    async listPendientes(input) {
      assertMemberOf(state, userId, input.householdId)
      const pendientes: Pendiente[] = []
      for (const pendiente of state.pendientes.values()) {
        if (
          pendiente.householdId === input.householdId &&
          pendiente.status === 'pending'
        ) {
          pendientes.push(pendiente)
        }
      }
      pendientes.sort(
        (left, right) => left.dueDate.getTime() - right.dueDate.getTime(),
      )
      return pendientes
    },
    async listPaidPendientesDueInMonth(input) {
      assertMemberOf(state, userId, input.householdId)
      const pendientes: Pendiente[] = []
      for (const pendiente of state.pendientes.values()) {
        if (
          pendiente.householdId === input.householdId &&
          pendiente.status === 'paid' &&
          pendiente.dueDate >= input.monthStart &&
          pendiente.dueDate <= input.monthEnd
        ) {
          pendientes.push(pendiente)
        }
      }
      pendientes.sort(
        (left, right) => left.dueDate.getTime() - right.dueDate.getTime(),
      )
      return pendientes
    },
    async updatePendiente(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      // Mirrors firestore.rules' isValidPendienteUpdate() requiring
      // resource.data.status == 'pending' -- keeps this fixture faithful to
      // the real rule even though the domain layer's own pre-check already
      // covers the sequential case today.
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      const category = state.categories.get(input.categoryId)
      if (
        category === undefined ||
        category.householdId !== input.householdId
      ) {
        throw new Error('Category not found')
      }
      const updated: Pendiente = {
        ...existing,
        categoryId: input.categoryId,
        name: input.name,
        dueDate: input.dueDate,
        expectedAmount: input.expectedAmount,
        recurring: input.recurring,
        autoDebit: input.autoDebit,
        paymentMethodId: input.paymentMethodId,
        // Absent unless true, the same as on create: a bill nobody is
        // being asked to check carries no such key.
        ...((input.amountCarried ?? existing.amountCarried) === true
          ? { amountCarried: true as const }
          : { amountCarried: undefined }),
        currency: input.currency,
      }
      state.pendientes.set(input.pendienteId, updated)
      return updated
    },
    async setPendienteRecurrence(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      // Mirrors firestore.rules' isPendienteRecurrenceEdit() excluding
      // Resúmenes: a card's monthly bill does not repeat, it is rebuilt
      // from the purchases that land in it.
      if (existing.cardId !== undefined) {
        throw new Error('A Resumen has no recurrence')
      }
      const updated: Pendiente = {
        ...existing,
        recurring: input.recurring,
        autoDebit: input.autoDebit,
      }
      state.pendientes.set(input.pendienteId, updated)
      return updated
    },
    async deletePendiente(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      // Mirrors firestore.rules' delete rule requiring
      // resource.data.status == 'pending'.
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      state.pendientes.delete(input.pendienteId)
    },
    async payPendientePartially(input) {
      assertMemberOf(state, userId, input.householdId)
      // Same anti-spoof check markPendientePaid makes: the Gasto this
      // writes has to be attributed to the caller.
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      // Mirrors firestore.rules' isValidPendientePartialPayment excluding
      // Resúmenes and bills with no figure yet.
      if (existing.cardId !== undefined || existing.expectedAmount === null) {
        throw new PendienteNotFoundError()
      }
      const createdAt = new Date()
      const expense: Expense = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        categoryId: existing.categoryId,
        memberId: input.memberId,
        paymentMethodId: input.paymentMethodId ?? null,
        authorDisplayName: input.authorDisplayName,
        name: existing.name,
        price: input.amount,
        comments: '',
        expenseDate: input.paymentDate,
        pendienteId: input.pendienteId,
        isService: existing.recurring,
        subcategory: null,
        currency: existing.currency ?? DEFAULT_CURRENCY,
        createdAt,
      }
      const updated: Pendiente = {
        ...existing,
        paidSoFar: (existing.paidSoFar ?? 0) + input.amount,
        partialExpenseIds: [...(existing.partialExpenseIds ?? []), expense.id],
      }
      state.expenses.set(expense.id, expense)
      state.pendientes.set(input.pendienteId, updated)
      return { pendiente: updated, expense }
    },
    async undoLastPartialPayment(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      const ids = existing.partialExpenseIds ?? []
      const lastId = ids[ids.length - 1]
      if (lastId === undefined) {
        throw new PendienteNotPartlyPaidError()
      }
      // Like the real adapter's tx.get of the Expense: what comes off the
      // running total is what that Gasto actually says, never a figure the
      // caller passes in.
      const expense = state.expenses.get(lastId)
      const undone = expense?.price ?? 0
      const updated: Pendiente = {
        ...existing,
        paidSoFar: Math.max(0, (existing.paidSoFar ?? 0) - undone),
        partialExpenseIds: ids.slice(0, -1),
      }
      state.expenses.delete(lastId)
      state.pendientes.set(input.pendienteId, updated)
      return updated
    },
    async markPendientePaid(input) {
      assertMemberOf(state, userId, input.householdId)
      // Mirrors createExpense's anti-spoof check: the caller must attribute
      // the generated Expense to themselves, not to another household
      // member. The real Firestore adapter never trusts input.memberId in
      // the first place (it resolves it via awaitAuthenticatedUserId), so
      // this exists to keep the double from allowing a spoof that
      // production never permits.
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      // One instant for every record this call writes, mirroring the real
      // adapter's single hoisted Timestamp.now() -- all of them are created
      // by the same commit.
      const createdAt = new Date()
      const expense: Expense = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        categoryId: existing.categoryId,
        memberId: input.memberId,
        paymentMethodId: input.paymentMethodId ?? null,
        authorDisplayName: input.authorDisplayName,
        name: existing.name,
        price: input.finalAmount,
        comments: '',
        expenseDate: input.paymentDate,
        pendienteId: input.pendienteId,
        // See firestoreHouseholdsDb: a Servicio is a recurring bill, not
        // merely one that passed through Pendientes on its way to being
        // paid.
        isService: existing.recurring,
        subcategory: null,
        // The bill's own currency: a dollar bill paid is a dollar gasto.
        currency: existing.currency ?? DEFAULT_CURRENCY,
        createdAt,
      }
      const updated: Pendiente = {
        ...existing,
        status: 'paid',
        paidExpenseId: expense.id,
        paidAt: input.paymentDate,
      }
      // Every record is built above before any store mutation below, so a
      // throw (e.g. from id generation) can never leave a partial write --
      // mirroring the all-or-nothing guarantee of the real adapter's
      // Firestore transaction.
      state.expenses.set(expense.id, expense)
      state.pendientes.set(input.pendienteId, updated)
      return { pendiente: updated, expense }
    },
    async markResumenPaid(input) {
      assertMemberOf(state, userId, input.householdId)
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const resumen = state.pendientes.get(input.resumenId)
      if (
        resumen?.householdId !== input.householdId ||
        resumen.cardId === undefined
      ) {
        throw new PendienteNotFoundError()
      }
      if (resumen.status !== 'pending') {
        throw new ResumenAlreadyPaidError(
          resumen.name,
          resumenMonthStart(resumen),
        )
      }
      // Like the real adapter's tx.get: a missing purchase fails the payment.
      const purchases = (resumen.purchaseIds ?? []).map((id) =>
        ownPurchase(state, input.householdId, id),
      )
      const payment = resumenPayment({
        resumen,
        purchases,
        categoryNameById: new Map(
          [...state.categories.values()]
            .filter((category) => category.householdId === input.householdId)
            .map((category) => [category.id, category.name]),
        ),
        amountPaid: input.amountPaid,
        paymentDate: input.paymentDate,
      })
      const createdAt = new Date()
      const expenses = payment.expenses.map((line): Expense => ({
        currency: input.currency,
        paymentMethodId: null,
        id: crypto.randomUUID(),
        householdId: input.householdId,
        categoryId: input.tarjetaCategoryId,
        memberId: input.memberId,
        authorDisplayName: input.authorDisplayName,
        name: line.name,
        price: line.price,
        comments: '',
        expenseDate: payment.expenseDate,
        pendienteId: resumen.id,
        isService: false,
        subcategory: line.subcategory,
        createdAt,
      }))
      const paidExpenseIds = expenses.map((expense) => expense.id)
      const updated: Pendiente = {
        ...resumen,
        status: 'paid',
        // What the card actually billed, known at last: it is whatever was
        // paid. A Resumen carries no figure of its own until then -- it is
        // an estimate of a bill nobody has seen.
        expectedAmount: input.amountPaid,
        estimatedAmount: resumen.estimatedAmount ?? 0,
        paidExpenseId: paidExpenseIds[0] ?? null,
        paidExpenseIds,
        paidAt: input.paymentDate,
      }
      for (const expense of expenses) {
        state.expenses.set(expense.id, expense)
      }
      state.pendientes.set(resumen.id, updated)
      for (const purchase of purchases) {
        state.cardPurchases.set(purchase.id, {
          ...purchase,
          paidResumenIds: [...purchase.paidResumenIds, resumen.id],
        })
      }
      return { pendiente: updated, expenses }
    },
    async markPendientePaidWithCard(input) {
      assertMemberOf(state, userId, input.householdId)
      if (input.memberId !== userId) {
        throw new HouseholdAccessDeniedError()
      }
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      // A card's own monthly bill is not something you put on a card.
      if (existing.cardId !== undefined) {
        throw new Error('A Resumen cannot be paid with a card')
      }
      if (existing.status !== 'pending') {
        throw new PendienteAlreadyPaidError()
      }
      const card = state.cards.get(input.cardId)
      if (card === undefined || card.householdId !== input.householdId) {
        throw new CardNotFoundError()
      }
      if (
        state.categories.get(input.resumenCategoryId)?.householdId !==
        input.householdId
      ) {
        throw new Error('Category not found')
      }
      const createdAt = new Date()
      const purchase: CardPurchase = {
        id: crypto.randomUUID(),
        householdId: input.householdId,
        cardId: input.cardId,
        // The bill's own category, so it reads as "Luz" under Servicios in
        // the Resumen it lands in rather than as an anonymous consumo.
        categoryId: existing.categoryId,
        memberId: input.memberId,
        authorDisplayName: input.authorDisplayName,
        name: existing.name,
        total: input.finalAmount,
        cuotas: input.cuotas,
        purchaseDate: input.paymentDate,
        comments: '',
        currency: input.currency,
        resumenShift: input.resumenShift,
        // Where it came from, so Gastos can leave it to Servicios.
        pendienteId: input.pendienteId,
        createdAt,
        paidResumenIds: [],
      }
      const resumenes = landCuotas({
        state,
        purchase,
        cardName: card.name,
        resumenCategoryId: input.resumenCategoryId,
        createdAt,
      })
      const updated: Pendiente = {
        ...existing,
        status: 'paid',
        // No Expense: the money has not left yet, and will leave through
        // the card's Resumen.
        paidExpenseId: null,
        paidPurchaseId: purchase.id,
        paidAt: input.paymentDate,
      }
      state.cardPurchases.set(purchase.id, purchase)
      for (const resumen of resumenes) {
        state.pendientes.set(resumen.id, resumen)
      }
      state.pendientes.set(input.pendienteId, updated)
      return { pendiente: updated, purchase }
    },
    async unmarkPendientePaid(input) {
      assertMemberOf(state, userId, input.householdId)
      const existing = state.pendientes.get(input.pendienteId)
      if (
        existing === undefined ||
        existing.householdId !== input.householdId
      ) {
        throw new PendienteNotFoundError()
      }
      if (existing.status !== 'paid') {
        throw new PendienteNotPaidError()
      }
      // Mirrors the real adapter: every Expense that payment created is
      // deleted outright, not just unlinked.
      for (const expenseId of existing.paidExpenseIds ??
        (existing.paidExpenseId === null ? [] : [existing.paidExpenseId])) {
        state.expenses.delete(expenseId)
      }
      // Paid with a credit card: what that payment created is a purchase
      // sitting in a Resumen, so undoing it takes the purchase out of that
      // Resumen as well. A purchase whose Resumen has itself been paid is
      // frozen -- ownUnlockedPurchase says so rather than leaving a consumo
      // behind with nothing owing it.
      const paidPurchaseId = existing.paidPurchaseId ?? null
      // A bill can point at a consumo that is no longer there -- one
      // deleted by hand, or by a conversion that did not know the bill
      // was pointing at it. Then there is nothing to take out of any
      // Resumen and the payment is undone all the same: refusing left
      // the bill stuck as paid with no way back ("me dice que no se
      // encontró el pago").
      const paidPurchase =
        paidPurchaseId === null
          ? undefined
          : state.cardPurchases.get(paidPurchaseId)
      if (paidPurchase !== undefined) {
        const purchase = ownUnlockedPurchase(
          state,
          input.householdId,
          paidPurchase.id,
        )
        moveCuotas(state, purchase, null, () => {
          throw new Error('undoing a payment creates no Resumen')
        })
        state.cardPurchases.delete(purchase.id)
      }
      const updated: Pendiente = {
        ...existing,
        status: 'pending',
        paidExpenseId: null,
        ...(paidPurchaseId === null ? {} : { paidPurchaseId: null }),
        paidAt: null,
        // Back to an estimate: the bill was only ever known through the
        // payment that is being undone.
        ...(existing.cardId === undefined
          ? {}
          : { paidExpenseIds: [], expectedAmount: null }),
      }
      state.pendientes.set(input.pendienteId, updated)
      for (const purchaseId of existing.purchaseIds ?? []) {
        const purchase = state.cardPurchases.get(purchaseId)
        if (purchase !== undefined) {
          state.cardPurchases.set(purchaseId, {
            ...purchase,
            paidResumenIds: purchase.paidResumenIds.filter(
              (id) => id !== existing.id,
            ),
          })
        }
      }
      return updated
    },
  }
}

export function createMemoryHouseholdsDb(): {
  asUser(userId: string): HouseholdsDb
  seedMembership(input: {
    readonly userId: string
    readonly householdId: string
    readonly displayName?: string
  }): void
  addMember(input: {
    readonly userId: string
    readonly householdId: string
    readonly displayName?: string
  }): void
  seedPendiente(pendiente: Pendiente): void
} {
  const state: MemoryState = {
    households: new Map(),
    members: new Map(),
    invites: new Map(),
    categories: new Map(),
    expenses: new Map(),
    pendientes: new Map(),
    cards: new Map(),
    cardPurchases: new Map(),
    projections: new Map(),
  }

  return {
    asUser(actingUserId) {
      return dbForUser(state, actingUserId)
    },
    seedMembership(input) {
      if (!state.households.has(input.householdId)) {
        throw new Error('Household not found')
      }
      if (state.members.has(input.userId)) {
        throw new AlreadyInHouseholdError()
      }
      state.members.set(input.userId, {
        householdId: input.householdId,
        joinedAt: new Date(),
        displayName: input.displayName ?? 'Miembro',
      })
    },
    addMember(input) {
      state.members.set(input.userId, {
        householdId: input.householdId,
        joinedAt: new Date(),
        displayName: input.displayName ?? 'Miembro',
      })
    },
    // Test-only escape hatch: createPendiente always writes status 'pending',
    // so this is the only way to get a 'paid' pendiente into the store to
    // verify listPendientes filters it out.
    seedPendiente(pendiente) {
      state.pendientes.set(pendiente.id, pendiente)
    },
  }
}
