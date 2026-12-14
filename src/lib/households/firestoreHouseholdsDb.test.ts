import { describe, expect, it } from 'vitest'
import rules from '../../../firestore.rules?raw'
import { CARD_BRANDS, PAYMENT_METHOD_KINDS } from '@/lib/cards'
import {
  categoryToDocument,
  expenseToDocument,
} from '@/lib/expenses/converters'
import { pendienteToDocument } from '@/lib/pendientes/converters'
import adapterSource from './firestoreHouseholdsDb.ts?raw'
import indexes from '../../../firestore.indexes.json'
import {
  AlreadyInHouseholdError,
  FIRESTORE_OPERATION_ACTIONS,
  FirestoreDeniedError,
} from './households'
import { mapHouseholdFirestoreError } from './firestoreHouseholdsDb'

// "No se pudo updateCategoryColor. Volvé a intentar." reached a real screen
// because a new adapter operation was added with no matching entry in
// FIRESTORE_OPERATION_ACTIONS -- FirestoreDeniedError falls back to the raw
// operation name verbatim when that lookup misses. Per-message unit tests
// only catch operations someone remembered to write a test for; this walks
// every withHouseholdAccess('...') call the adapter source actually makes
// and fails if any of them has no translation, so adding an operation
// without a Spanish phrase is a build-time failure, not a screenshot from a
// household member.
describe('FIRESTORE_OPERATION_ACTIONS', () => {
  it('has a Spanish phrase for every operation the adapter calls withHouseholdAccess with', () => {
    const operations = [
      ...adapterSource.matchAll(/withHouseholdAccess\(\s*\n?\s*'([a-zA-Z]+)'/g),
    ].map((match) => match[1])
    expect(operations.length).toBeGreaterThan(10)

    const untranslated = [...new Set(operations)].filter(
      (operation) => FIRESTORE_OPERATION_ACTIONS[operation] === undefined,
    )
    expect(untranslated).toEqual([])
  })
})

describe('mapHouseholdFirestoreError', () => {
  it('rethrows permission-denied as FirestoreDeniedError with the operation', () => {
    expect(() =>
      mapHouseholdFirestoreError(
        { code: 'permission-denied' },
        'createExpense',
      ),
    ).toThrow(FirestoreDeniedError)
    expect(
      () =>
        mapHouseholdFirestoreError(
          { code: 'permission-denied' },
          'createExpense',
        ),
      // A refused write says so, says that retrying will not help, and
      // names itself -- "volvé a intentar" was a lie here, and every
      // failure in the app read the same. Per direct feedback.
    ).toThrow(/No se pudo agregar el gasto\. La base rechazó el permiso/)
  })

  it('includes the Firebase message when permission-denied has one', () => {
    expect(() =>
      mapHouseholdFirestoreError(
        {
          code: 'permission-denied',
          message: 'Missing or insufficient permissions.',
        },
        'findOrCreateCategory',
      ),
    ).toThrow(/No se pudo guardar la categoría\. La base rechazó el permiso/)
  })

  it('rethrows firestore/permission-denied as FirestoreDeniedError', () => {
    expect(() =>
      mapHouseholdFirestoreError(
        { code: 'firestore/permission-denied' },
        'listCategories',
      ),
    ).toThrow('No se pudo cargar las categorías. Volvé a intentar.')
  })

  it('rethrows other errors unchanged', () => {
    const error = new Error('Household not found')
    expect(() => mapHouseholdFirestoreError(error)).toThrow(error)
  })

  it('rethrows AlreadyInHouseholdError unchanged', () => {
    const error = new AlreadyInHouseholdError()
    expect(() => mapHouseholdFirestoreError(error)).toThrow(error)
  })
})

describe('firestore.rules founder membership', () => {
  it('requires the founder membership path to create a new household', () => {
    expect(rules).toContain(
      '!exists(/databases/$(database)/documents/households/$(request.resource.data.household_id))',
    )
  })

  it('keeps founder membership fields to household_id, joined_at, and display_name', () => {
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'joined_at', 'display_name'])",
    )
  })
})

describe('firestore.rules member display name updates', () => {
  it('lets a member update only their own display_name, nothing else', () => {
    expect(rules).toMatch(
      /match \/household_members\/\{userId\}[\s\S]*allow update: if isSignedIn\(\)\s*\n\s*&& request\.auth\.uid == userId\s*\n\s*&& isValidDisplayNameUpdate\(\);/,
    )
  })

  it('restricts the diff to exactly display_name and requires a non-empty string', () => {
    expect(rules).toContain('function isValidDisplayNameUpdate()')
    expect(rules).toContain(
      "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['display_name'])",
    )
    expect(rules).toContain('request.resource.data.display_name is string')
    expect(rules).toContain('request.resource.data.display_name.size() > 0')
  })
})

describe('firestore.rules household updates', () => {
  it('lets members update the household name and monthly budget', () => {
    expect(rules).toContain(
      "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['monthly_budget', 'monthly_budgets', 'name'])",
    )
    expect(rules).toContain('request.resource.data.name is string')
    expect(rules).toContain('request.resource.data.name.size() > 0')
  })
})

// The in-memory database used by every other test persists monthly_budgets
// on its own, so a Firestore adapter that quietly dropped the field looked
// green everywhere -- and in production each save wrote only the flat
// monthly_budget, leaving every month reading the same number while the
// form reported success. These read the adapter's source for the same
// reason the rules above are read as text: there is no emulator in CI.
describe('the adapter persists per-month budgets', () => {
  it('writes monthly_budgets when the budget alone is updated', () => {
    const body = adapterSource.slice(
      adapterSource.indexOf('async updateMonthlyBudget'),
      adapterSource.indexOf('async updateHousehold'),
    )
    expect(body).toContain('monthly_budgets: input.monthlyBudgets')
  })

  // Same reason: every test above runs against the memory database, so a
  // Firestore adapter that dropped the currency would look green here while
  // in production every dollar consumo landed in the peso Resumen -- and
  // was then subtracted from the peso budget.
  it('stamps the currency on a card purchase and on the Resumen it creates', () => {
    const body = adapterSource.slice(
      adapterSource.indexOf('async createCardPurchase'),
      adapterSource.indexOf('async updateCardPurchase'),
    )
    expect(body).toContain('currency: input.currency')
    expect(body).toContain(
      'resumenIdFor(input.cardId, cuota.monthStart, input.currency)',
    )
    const newResumen = adapterSource.slice(
      adapterSource.indexOf('function newResumenDocument'),
    )
    expect(newResumen.slice(0, newResumen.indexOf('\n}\n'))).toContain(
      'currency: input.currency',
    )
  })

  // The same class of bug, and it did reach production: every cuota path
  // moves the *estimate*, and only loading a statement sets what is owed.
  // createCardPurchase merged a cuota into an existing Resumen by writing
  // expected_amount, which the rules refuse -- so logging a purchase onto
  // a month that already had a Resumen failed outright, while the memory
  // adapter (which has no rules) stayed green.
  it.each([
    ['async createCardPurchase', 'async updateCardPurchase'],
    [
      'async function moveCardPurchaseCuotas',
      'export function createFirestoreHouseholdsDb',
    ],
  ])('moves the estimate and not the bill in %s', (from, to) => {
    const body = adapterSource.slice(
      adapterSource.indexOf(from),
      adapterSource.indexOf(to),
    )

    expect(body).toContain('estimated_amount:')
    expect(body).not.toContain('expected_amount:')
  })

  // Every value the app can write has to be a value the rules accept, and
  // the two lists live in different files. 'mercadopago' was added to the
  // app's brands and never to the rules, so adding a Mercado Pago account
  // was refused outright in production -- with a message that said only
  // "volvé a intentar". Derived from the app's own constants so the next
  // brand or kind cannot drift the same way.
  it.each(CARD_BRANDS.map((brand) => brand.value))(
    'lets a card be branded %s',
    (brand) => {
      const fn = ruleFunction('isValidCard')

      expect(fn).toContain(`'${brand}'`)
    },
  )

  it.each(PAYMENT_METHOD_KINDS.map((kind) => kind.value))(
    'lets a method be of kind %s',
    (kind) => {
      const fn = ruleFunction('isValidCard')

      expect(fn).toContain(`'${kind}'`)
    },
  )

  it('creates a Resumen owing nothing, with its estimate', () => {
    const newResumen = adapterSource.slice(
      adapterSource.indexOf('function newResumenDocument'),
    )
    const body = newResumen.slice(0, newResumen.indexOf('\n}\n'))

    expect(body).toContain('expectedAmount: null')
    expect(body).toContain('estimated_amount: input.amount')
  })

  it('rewrites the currency when a purchase is edited', () => {
    const body = adapterSource.slice(
      adapterSource.indexOf('async updateCardPurchase'),
      adapterSource.indexOf('async deleteCardPurchase'),
    )
    expect(body).toContain('currency: input.currency')
  })

  // A projection is the household's, shared between its members -- so the
  // rules have to let every member of it write the same document, and the
  // adapter has to write the fields the converter reads back.
  it('writes a projection as one whole document under the household id', () => {
    const body = adapterSource.slice(
      adapterSource.indexOf('async saveProjection'),
      adapterSource.indexOf('async listCards'),
    )
    expect(body).toContain(
      'projectionIdFor(input.householdId, input.monthStart)',
    )
    expect(body).toContain('household_id: input.householdId')
    expect(body).toContain('excluded,')
    expect(body).toContain('overrides,')
  })

  it('writes monthly_budgets when the name and budget are updated together', () => {
    const body = adapterSource.slice(
      adapterSource.indexOf('async updateHousehold'),
      adapterSource.indexOf('async getOrCreateInvite'),
    )
    expect(body).toContain('monthly_budgets: input.monthlyBudgets')
  })

  it('gives a brand-new household the snapshot for the month it was created in', () => {
    expect(adapterSource).toContain(
      'monthlyBudgets: { [monthKey(now.toDate())]: input.monthlyBudget }',
    )
  })
})

describe('firestore.rules currencies', () => {
  it('accepts a currency on an expense, and only the two the app knows', () => {
    expect(rules).toContain("'subcategory', 'currency', 'payment_method_id'")
    expect(rules).toContain(
      "(!('currency' in data) || data.currency in ['ARS', 'USD', 'BOTH'])",
    )
    // Absent on every method written before kinds existed, which were all
    // credit cards.
    expect(rules).toContain(
      "(!('kind' in data) || data.kind in ['efectivo', 'cuenta', 'debito', 'credito'])",
    )
  })
})

describe('firestore.rules invite join', () => {
  it('lets any signed-in user get an invite by token', () => {
    expect(rules).toMatch(
      /match \/household_invites\/\{token\}[\s\S]*allow get: if isSignedIn\(\);/,
    )
  })

  it('keeps invite list members-only', () => {
    expect(rules).toMatch(
      /match \/household_invites\/\{token\}[\s\S]*allow list: if isSignedIn\(\) && isMemberOf\(resource\.data\.household_id\);/,
    )
  })

  it('requires invite_token on join membership writes', () => {
    expect(rules).toContain('function isValidJoinMembership(data)')
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'joined_at', 'invite_token', 'display_name'])",
    )
    expect(rules).toContain(
      'exists(/databases/$(database)/documents/household_invites/$(data.invite_token))',
    )
    expect(rules).toContain(
      'get(/databases/$(database)/documents/household_invites/$(data.invite_token)).data.household_id == data.household_id',
    )
  })

  it('does not allow joining an existing household without a token', () => {
    expect(rules).toContain(
      'exists(/databases/$(database)/documents/households/$(request.resource.data.household_id))',
    )
    expect(rules).toContain('&& isValidJoinMembership(request.resource.data)')
  })
})

describe('firestore.rules categories', () => {
  it('lets members get a missing category id for their household so find-or-create can run', () => {
    expect(rules).toContain('function isOwnHouseholdCategoryId(categoryId)')
    expect(rules).toContain(
      'allow get: if isSignedIn()\n        && resource == null\n        && isOwnHouseholdCategoryId(categoryId);',
    )
    expect(rules).toContain(
      'allow get: if isSignedIn()\n        && resource != null\n        && isMemberOf(resource.data.household_id);',
    )
  })

  it('lets only household members list existing categories', () => {
    expect(rules).toMatch(
      /match \/categories\/\{categoryId\}[\s\S]*allow list: if isMemberOf\(resource\.data\.household_id\);/,
    )
  })

  it('lets members create categories and founders seed them with the household', () => {
    expect(rules).toContain('function isValidCategory(data)')
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'name', 'color', 'monthly_budget', 'monthly_budget_usd', 'created_at'])",
    )
    expect(rules).toContain("data.color.matches('^#[0-9a-fA-F]{6}$')")
    // The category ceiling is optional -- every category written before it
    // existed has no such key -- and can never be negative.
    expect(rules).toContain(
      "(!('monthly_budget' in data) || (data.monthly_budget is number && data.monthly_budget >= 0))",
    )
    expect(rules).toContain('function canWriteCategoryFor(householdId)')
    expect(rules).toContain(
      'allow create: if isValidCategory(request.resource.data)',
    )
    expect(rules).toContain(
      '&& canWriteCategoryFor(request.resource.data.household_id)',
    )
  })

  it('lets a member change only a category’s color, name or ceiling, never its household or createdAt', () => {
    expect(rules).toContain('function isValidCategoryUpdate()')
    expect(rules).toContain(
      "hasOnly(['color', 'name', 'monthly_budget', 'monthly_budget_usd'])",
    )
    expect(rules).toContain(
      'request.resource.data.household_id == resource.data.household_id\n        && request.resource.data.created_at == resource.data.created_at',
    )
    // isValidCategory is re-run on the result, so the color still has to look
    // like a hex color and the name still has to be non-blank after the edit.
    expect(rules).toContain('&& isValidCategory(request.resource.data);')
    expect(rules).toMatch(
      /match \/categories\/\{categoryId\}[\s\S]*allow update: if isMemberOf\(resource\.data\.household_id\)\n\s*&& isValidCategoryUpdate\(\);/,
    )
  })

  it('lets a member delete a category', () => {
    expect(rules).toMatch(
      /match \/categories\/\{categoryId\}[\s\S]*allow delete: if isMemberOf\(resource\.data\.household_id\);/,
    )
  })
})

describe('firestore.indexes.json covers the expense queries', () => {
  // Firestore appends an implicit __name__ sort to any ordered query, so a
  // query ordering by expense_date alone needs a *different* composite index
  // than one ordering by expense_date then created_at. Shipping the first kind
  // fails only in production, with "The query requires an index" -- exactly
  // what Histórico hit. Every expense query therefore carries both orders, so
  // one declared index serves all of them.
  it('orders every expense query by expense_date and then created_at', () => {
    const orderings = [
      ...adapterSource.matchAll(/orderBy\('expense_date', 'desc'\),\s*(\S+)/g),
    ]
    expect(orderings.length).toBeGreaterThan(0)
    for (const [, next] of orderings) {
      expect(next).toBe("orderBy('created_at',")
    }
  })

  it('declares the composite index those queries need', () => {
    const expenseIndex = indexes.indexes.find(
      (index) => index.collectionGroup === 'expenses',
    )
    expect(expenseIndex?.fields).toEqual([
      { fieldPath: 'household_id', order: 'ASCENDING' },
      { fieldPath: 'expense_date', order: 'DESCENDING' },
      { fieldPath: 'created_at', order: 'DESCENDING' },
    ])
  })
})

describe('firestore.rules pendiente category repoint', () => {
  // Renaming or merging a category has to move every Pendiente that references
  // it, paid ones included -- otherwise a paid bill would keep pointing at a
  // category that no longer exists. This is the one exception to "paid Pendientes
  // are frozen", and it is deliberately narrow.
  it('permits a category_id-only update even on a paid Pendiente', () => {
    expect(rules).toContain('function isPendienteCategoryRepoint()')
    expect(rules).toContain("hasOnly(['category_id'])")
    expect(rules).toContain('|| isPendienteCategoryRepoint() ||')
  })

  it('requires the destination category to exist in the same household', () => {
    const fn = ruleFunction('isPendienteCategoryRepoint')
    expect(fn).toContain(
      'exists(/databases/$(database)/documents/categories/$(request.resource.data.category_id))',
    )
    expect(fn).toContain(
      'get(/databases/$(database)/documents/categories/$(request.resource.data.category_id)).data.household_id == resource.data.household_id',
    )
  })

  it('does not let the repoint carry any other field along', () => {
    expect(rules).toMatch(
      /function isPendienteCategoryRepoint\(\)[\s\S]*affectedKeys\(\)\n\s*\.hasOnly\(\['category_id'\]\)/,
    )
  })
})

describe('firestore.rules expenses', () => {
  it('lets only household members read expenses', () => {
    expect(rules).toMatch(
      /match \/expenses\/\{expenseId\}[\s\S]*allow read: if isMemberOf\(resource\.data\.household_id\);/,
    )
  })

  it('lets members create expenses attributed to themselves with price and date checks', () => {
    expect(rules).toContain('function isValidExpense(data)')
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'category_id', 'member_id', 'name', 'price', 'comments', 'expense_date', 'pendiente_id', 'is_service', 'subcategory', 'currency', 'payment_method_id', 'created_at', 'author_display_name'])",
    )
    expect(rules).toContain('data.price is number')
    expect(rules).toContain('data.price > 0')
    expect(rules).toContain('data.expense_date is timestamp')
    expect(rules).toContain('expenseDateNotInFuture(data.expense_date)')
    expect(rules).not.toContain('data.expense_date <= request.time')
    expect(rules).toContain(
      'request.resource.data.member_id == request.auth.uid',
    )
    expect(rules).toMatch(
      /match \/expenses\/\{expenseId\}[\s\S]*allow create: if isMemberOf\(request\.resource\.data\.household_id\)/,
    )
    expect(rules).toContain('function isValidExpenseUpdate()')
    // member_id/author_display_name may change together now (reassigning
    // an Expense's author), validated by isValidExpenseReassign rather
    // than frozen unchanged the way they used to be.
    expect(rules).toContain('function isValidExpenseReassign()')
    expect(rules).toContain(
      'exists(/databases/$(database)/documents/household_members/$(request.resource.data.member_id))',
    )
    expect(rules).toContain(
      'get(/databases/$(database)/documents/household_members/$(request.resource.data.member_id)).data.household_id == request.resource.data.household_id',
    )
    expect(rules).toMatch(
      /match \/expenses\/\{expenseId\}[\s\S]*allow update: if isMemberOf\(resource\.data\.household_id\)/,
    )
    expect(rules).toContain('function isValidExpenseUpdate()')
    expect(rules).toContain('function expenseDateNotInFuture(expenseDate)')
    // pendiente_id: null for a plain Gasto, or a real Pendiente in this same
    // household for a "servicio" Expense created by markPendientePaid.
    expect(rules).toContain('data.pendiente_id == null')
    expect(rules).toContain(
      'exists(/databases/$(database)/documents/pendientes/$(data.pendiente_id))',
    )
    expect(rules).toContain(
      'get(/databases/$(database)/documents/pendientes/$(data.pendiente_id)).data.household_id == data.household_id',
    )
    expect(rules).toContain(
      "expenseDate < request.time + duration.value(1, 'd')",
    )
    expect(rules).not.toContain('request.time.year')
    expect(rules).not.toContain('request.time.month')
    expect(rules).not.toContain('request.time.day')
    expect(rules).toContain(
      "hasOnly(['name', 'price', 'category_id', 'comments', 'expense_date', 'member_id', 'author_display_name', 'is_service', 'currency', 'payment_method_id'])",
    )
    expect(rules).toMatch(
      /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\s*\.hasAny\(\['household_id', 'created_at'\]\)/,
    )
    expect(rules).toMatch(
      /allow update: if isMemberOf\(resource\.data\.household_id\)\s*&& \(isValidExpenseUpdate\(\) \|\| isPendienteCategoryRepoint\(\)\);/,
    )
    expect(rules).toMatch(
      /match \/expenses\/\{expenseId\}[\s\S]*allow delete: if isMemberOf\(resource\.data\.household_id\);/,
    )
  })
})

describe('firestore.rules pendientes', () => {
  it('lets only household members read pendientes', () => {
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow read: if isMemberOf\(resource\.data\.household_id\);/,
    )
  })

  it('requires the exact field set and a category belonging to the same household', () => {
    expect(rules).toContain('function isValidPendiente(data)')
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'category_id', 'name', 'due_date', 'expected_amount', 'estimated_amount', 'recurring', 'auto_debit', 'payment_method_id', 'status', 'paid_expense_id', 'paid_at', 'created_at', 'card_id', 'currency', 'purchase_ids', 'amount_carried'])",
    )
    expect(rules).toContain('data.due_date is timestamp')
    expect(rules).toContain(
      'data.expected_amount == null || (data.expected_amount is number && data.expected_amount > 0)',
    )
    expect(rules).toContain('data.recurring is bool')
    expect(rules).toContain(
      'exists(/databases/$(database)/documents/categories/$(data.category_id))',
    )
    expect(rules).toContain(
      'get(/databases/$(database)/documents/categories/$(data.category_id)).data.household_id == data.household_id',
    )
  })

  it('requires household_id and category_id to be non-empty strings', () => {
    expect(rules).toMatch(
      /function isValidPendiente\(data\) \{[\s\S]*?data\.household_id is string[\s\S]*?data\.household_id\.size\(\) > 0/,
    )
    expect(rules).toMatch(
      /function isValidPendiente\(data\) \{[\s\S]*?data\.category_id is string[\s\S]*?data\.category_id\.size\(\) > 0/,
    )
  })

  it('requires a non-blank name', () => {
    expect(rules).toMatch(
      /function isValidPendiente\(data\) \{[\s\S]*?data\.name is string[\s\S]*?data\.name\.size\(\) > 0[\s\S]*?data\.name\.matches\('\.\*\\\\S\.\*'\)/,
    )
  })

  it('blocks creating a pendiente with any status other than pending', () => {
    expect(rules).toContain("data.status == 'pending'")
  })

  it('blocks creating a pendiente with a non-null paid_expense_id', () => {
    expect(rules).toContain('data.paid_expense_id == null')
  })

  it('lets members create pendientes', () => {
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow create: if isMemberOf\(request\.resource\.data\.household_id\)\s*&& isValidPendiente\(request\.resource\.data\)/,
    )
  })

  it('lets members update a still-pending pendiente, restricted to the editable fields', () => {
    expect(rules).toContain('function isValidPendienteUpdate()')
    expect(rules).toContain("resource.data.status == 'pending'")
    expect(rules).toMatch(
      /function isValidPendienteUpdate\(\) \{[\s\S]*?request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\s*\.hasOnly\(\['name', 'category_id', 'due_date', 'expected_amount', 'recurring', 'auto_debit', 'payment_method_id', 'currency', 'amount_carried'\]\)/,
    )
    expect(rules).toMatch(
      /function isValidPendienteUpdate\(\) \{[\s\S]*?!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\s*\.hasAny\(\['household_id', 'status', 'paid_expense_id', 'paid_purchase_id', 'paid_at', 'created_at'\]\)/,
    )
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow update: if isMemberOf\(resource\.data\.household_id\)\s*&& \([^;]*isValidPendienteUpdate\(\)[^;]*isValidPendienteMarkPaid\(\)[^;]*\);/,
    )
  })

  it('re-validates the updated category against the same household on update', () => {
    expect(rules).toMatch(
      /function isValidPendienteUpdate\(\) \{[\s\S]*?exists\(\/databases\/\$\(database\)\/documents\/categories\/\$\(request\.resource\.data\.category_id\)\)/,
    )
    expect(rules).toMatch(
      /function isValidPendienteUpdate\(\) \{[\s\S]*?get\(\/databases\/\$\(database\)\/documents\/categories\/\$\(request\.resource\.data\.category_id\)\)\.data\.household_id == resource\.data\.household_id/,
    )
  })

  it('lets members delete a still-pending pendiente only', () => {
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow delete: if isMemberOf\(resource\.data\.household_id\)\s*&& resource\.data\.status == 'pending';/,
    )
  })
})

// True multi-writer race behavior and the rules' actual server-side
// enforcement are unverifiable without a Firestore emulator in this repo's
// CI -- this is structural inspection only. The memory-double concurrency
// test in pendientes.test.ts is what actually behaviorally proves the
// idempotency logic.
describe('firestore.rules pendientes mark-paid', () => {
  it('defines isValidPendienteMarkPaid with a diff restricted to status, paid_expense_id, and paid_at, requiring the stored status to still be pending', () => {
    expect(rules).toContain('function isValidPendienteMarkPaid()')
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?resource\.data\.status == 'pending'/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['status', 'paid_expense_id', 'paid_at'\]\)/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?request\.resource\.data\.status == 'paid'/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?resource\.data\.paid_expense_id == null/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?request\.resource\.data\.paid_expense_id is string[\s\S]*?request\.resource\.data\.paid_expense_id\.size\(\) > 0/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?resource\.data\.paid_at == null/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?request\.resource\.data\.paid_at is timestamp/,
    )
  })

  // Regression: a Pendiente written before paid_at existed has no such key
  // at all, not just a null value -- resource.data.paid_at == null alone
  // errors (rather than reading as null) on a document missing the key,
  // denying every mark-paid attempt on any pre-existing Pendiente.
  it('tolerates a Pendiente doc with no paid_at key at all, not just a null one', () => {
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?!\('paid_at' in resource\.data\) \|\| resource\.data\.paid_at == null/,
    )
  })

  it('requires paid_expense_id to reference a real Expense in the same household, closing the fake-payment-record gap', () => {
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?existsAfter\(\/databases\/\$\(database\)\/documents\/expenses\/\$\(request\.resource\.data\.paid_expense_id\)\)/,
    )
    expect(rules).toMatch(
      /function isValidPendienteMarkPaid\(\) \{[\s\S]*?getAfter\(\/databases\/\$\(database\)\/documents\/expenses\/\$\(request\.resource\.data\.paid_expense_id\)\)\.data\.household_id == resource\.data\.household_id/,
    )
  })

  // Firestore spends at most 1000 expressions on a request, and a batch is
  // one request, so the alternatives tried before the matching one are paid
  // for on every document. The two that arrive in batches of many bills go
  // first; anything else in front of them breaks renaming a card. Proved
  // against the emulator in firestoreRules.rules-test.ts.
  it('tries the two batched kinds of update first', () => {
    expect(rules).toContain(
      '&& (isResumenRename() || isPendienteCategoryRepoint() || isValidPendienteUpdate()',
    )
  })

  it('ORs isValidPendienteMarkPaid into the pendiente update rule alongside isValidPendienteUpdate', () => {
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow update: if isMemberOf\(resource\.data\.household_id\)\s*&& \([^;]*isValidPendienteUpdate\(\)[^;]*isValidPendienteMarkPaid\(\)[^;]*\);/,
    )
  })
})

describe('firestore.rules pendientes unmark-paid', () => {
  // The reverse of mark-paid: undoes a mistaken payment. Diff restricted to
  // exactly the same three fields mark-paid touches, moving the other way
  // (paid -> pending, both id/date fields cleared), and only starting from
  // a stored status of 'paid'.
  it('defines isValidPendienteUnmarkPaid with a diff restricted to status, paid_expense_id, and paid_at, requiring the stored status to still be paid', () => {
    expect(rules).toContain('function isValidPendienteUnmarkPaid()')
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?resource\.data\.status == 'paid'/,
    )
    // Spelled out rather than matched loosely: the old pattern was lazy
    // enough to find a different rule's hasOnly further down the file and
    // pass while saying nothing about this one.
    expect(ruleFunction('isValidPendienteUnmarkPaid')).toContain(
      ".hasOnly(['status', 'paid_expense_id', 'paid_expense_ids', 'paid_purchase_id', 'paid_at', 'expected_amount'])",
    )
    // Undoing a Resumen's payment takes its bill back off with it; an
    // ordinary bill keeps the amount it was always expecting.
    expect(ruleFunction('isValidPendienteUnmarkPaid')).toContain(
      "(('card_id' in resource.data) && request.resource.data.get('expected_amount', null) == null)",
    )
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?request\.resource\.data\.status == 'pending'/,
    )
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?request\.resource\.data\.paid_expense_id == null/,
    )
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?request\.resource\.data\.paid_at == null/,
    )
  })

  // The Expense mark-paid created must actually be gone by the end of this
  // same commit -- otherwise a client could unlink it here while leaving it
  // to linger as an orphan, silently keeping the household's real spend
  // total higher than every visible Pendiente/Expense would suggest.
  it('confirms the linked Expense was actually deleted in the same commit, not just unlinked', () => {
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?!existsAfter\(\/databases\/\$\(database\)\/documents\/expenses\/\$\(resource\.data\.paid_expense_id\)\)/,
    )
  })

  // Same missing-vs-null gotcha as mark-paid's own paid_at tolerance --
  // guards a Pendiente doc where paid_expense_id is missing the key
  // entirely rather than erroring the whole unmark attempt.
  it('tolerates a Pendiente doc with no paid_expense_id key at all, not just a null one', () => {
    expect(rules).toMatch(
      /function isValidPendienteUnmarkPaid\(\) \{[\s\S]*?!\('paid_expense_id' in resource\.data\)\s*\|\|\s*resource\.data\.paid_expense_id == null/,
    )
  })
})

describe('markPendientePaid adapter', () => {
  it('resolves memberId via awaitAuthenticatedUserId, not trusted from input, and uses it to attribute the generated expense', () => {
    expect(adapterSource).toMatch(
      /async markPendientePaid\(input\) \{[\s\S]*?const memberId = await awaitAuthenticatedUserId\(firestore\)/,
    )
    // Scoped to markPendientePaid's own body (it's the adapter's last
    // method, so slicing from its declaration to EOF captures exactly
    // that) rather than the whole file -- updateExpense legitimately
    // writes `memberId: input.memberId` elsewhere now, for reassigning an
    // Expense's author (rules-validated, see isValidExpenseReassign), and
    // that is not the same trust boundary this guards: markPendientePaid's
    // memberId must always come from the authenticated caller, never from
    // client input, since it attributes a brand-new Expense rather than
    // reassigning an existing one under an explicit membership check.
    const markPendientePaidSource = adapterSource.slice(
      adapterSource.indexOf('async markPendientePaid(input) {'),
    )
    expect(markPendientePaidSource).not.toMatch(/memberId: input\.memberId/)
  })

  it('runs the status transition and expense creation inside a single Firestore transaction', () => {
    expect(adapterSource).toMatch(
      /async markPendientePaid\(input\) \{[\s\S]*?runTransaction\(firestore, async \(tx\) => \{/,
    )
  })

  it('reads the pendiente via tx.get before issuing any write, and throws PendienteAlreadyPaidError when it is no longer pending', () => {
    expect(adapterSource).toMatch(
      /async markPendientePaid\(input\) \{[\s\S]*?const pendienteSnap = await tx\.get\(pendienteRef\)[\s\S]*?if \(current\.status !== 'pending'\) \{[\s\S]*?throw new PendienteAlreadyPaidError\(\)/,
    )
  })

  it('writes the expense via tx.set before updating the pendiente status via tx.update', () => {
    expect(adapterSource).toMatch(
      /async markPendientePaid\(input\) \{[\s\S]*?tx\.set\(expenseRef, \{[\s\S]*?tx\.update\(pendienteRef, \{[\s\S]*?status: 'paid',[\s\S]*?paid_expense_id: expenseRef\.id,/,
    )
  })

  // runTransaction retries its callback on contention. A doc ref minted
  // inside the callback would get a fresh client-side id on every attempt,
  // so the id written to the store could drift from the one handed back to
  // the caller -- hoisting it out pins one id for the whole operation.
  it('mints the expense doc ref outside the runTransaction callback so retries keep one stable id', () => {
    expect(adapterSource).toMatch(
      /async markPendientePaid\(input\) \{[\s\S]*?const expenseRef = doc\(collection\(firestore, 'expenses'\)\)[\s\S]*?runTransaction\(firestore, async \(tx\) => \{/,
    )
  })
})

describe('unmarkPendientePaid adapter', () => {
  it('runs the status transition and expense deletion inside a single Firestore transaction', () => {
    expect(adapterSource).toMatch(
      /async unmarkPendientePaid\(input\) \{[\s\S]*?runTransaction\(firestore, async \(tx\) => \{/,
    )
  })

  it('reads the pendiente via tx.get before issuing any write, and throws PendienteNotPaidError when it is not paid', () => {
    expect(adapterSource).toMatch(
      /async unmarkPendientePaid\(input\) \{[\s\S]*?const pendienteSnap = await tx\.get\(pendienteRef\)[\s\S]*?if \(current\.status !== 'paid'\) \{[\s\S]*?throw new PendienteNotPaidError\(\)/,
    )
  })

  it('deletes every Expense the payment created via tx.delete before updating the pendiente back to pending', () => {
    expect(adapterSource).toMatch(
      /async unmarkPendientePaid\(input\) \{[\s\S]*?current\.paidExpenseIds \?\?[\s\S]*?tx\.delete\(doc\(firestore, 'expenses', expenseId\)\)[\s\S]*?tx\.update\(pendienteRef, \{[\s\S]*?status: 'pending',[\s\S]*?paid_expense_id: null,[\s\S]*?paid_at: null,/,
    )
  })

  it("unlocks a Resumen's purchases in the same transaction", () => {
    expect(adapterSource).toMatch(
      /async unmarkPendientePaid\(input\) \{[\s\S]*?tx\.update\(doc\(firestore, 'card_purchases', purchaseId\), \{\s*paid_resumen_ids: arrayRemove\(current\.id\),/,
    )
  })
})

describe('listRecentExpenses adapter', () => {
  it('scopes to the household, orders newest expense_date first with created_at as tiebreaker, and applies the caller limit', () => {
    expect(adapterSource).toMatch(
      /async listRecentExpenses\(input\) \{[\s\S]*?where\('household_id', '==', input\.householdId\),[\s\S]*?orderBy\('expense_date', 'desc'\),[\s\S]*?orderBy\('created_at', 'desc'\),[\s\S]*?limit\(input\.limit\),[\s\S]*?\}/,
    )
  })
})

describe('listPendientes adapter', () => {
  it('scopes to the household, filters to pending status, and orders by due date ascending -- matching the household_id+status+due_date composite index', () => {
    expect(adapterSource).toMatch(
      /async listPendientes\(input\) \{[\s\S]*?where\('household_id', '==', input\.householdId\),[\s\S]*?where\('status', '==', 'pending'\),[\s\S]*?orderBy\('due_date', 'asc'\),[\s\S]*?\}/,
    )
  })
})

describe('createExpense adapter', () => {
  it('waits for auth before writing so Firestore sees request.auth', () => {
    expect(adapterSource).toMatch(
      /async createExpense\([\s\S]*awaitAuthenticatedUserId\(firestore\)/,
    )
  })

  it('treats a missing Firebase user as not signed in instead of a membership denial', () => {
    expect(adapterSource).toContain('throw new NotSignedInError()')
  })
})

describe('updatePendiente/deletePendiente adapter', () => {
  // The domain layer's own getPendienteOrThrow always pre-checks status
  // before either adapter method runs, so this re-check is otherwise never
  // exercised by any test that goes through the domain wrapper -- assert it
  // exists in the compiled adapter source directly, same convention as the
  // other adapter-source checks in this file.
  it('re-checks status against a fresh read before writing, throwing PendienteAlreadyPaidError', () => {
    expect(adapterSource).toMatch(
      /async updatePendiente\(input\) \{[\s\S]*?if \(current\.status !== 'pending'\) \{[\s\S]*?throw new PendienteAlreadyPaidError\(\)/,
    )
    expect(adapterSource).toMatch(
      /async deletePendiente\(input\) \{[\s\S]*?status !== 'pending'[\s\S]*?throw new PendienteAlreadyPaidError\(\)/,
    )
  })
})

describe('firestore.rules cards', () => {
  it('lets household members read, create, edit and delete cards', () => {
    const block = rules.slice(rules.indexOf('match /cards/{cardId} {'))
    const body = block.slice(0, block.indexOf('\n    }\n'))
    expect(body).toContain(
      'allow read: if isMemberOf(resource.data.household_id);',
    )
    expect(body).toContain(
      'allow create: if isMemberOf(request.resource.data.household_id)',
    )
    // All three keys the card's one "Guardar" writes. Short of this, saving
    // a card after picking its brand is refused in production.
    expect(body).toContain(
      "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name', 'kind', 'currency', 'brand', 'closings'])",
    )
    // Deleting a card is a real action in Ajustes now. The "nothing points
    // at it" check lives in the adapter, since rules cannot query.
    expect(body).toContain(
      'allow delete: if isMemberOf(resource.data.household_id);',
    )
  })

  it('restricts card fields and requires a non-blank name', () => {
    expect(rules).toContain('function isValidCard(data)')
    expect(rules).toContain(
      "data.keys().hasOnly(['household_id', 'name', 'kind', 'currency', 'brand', 'closings', 'created_at'])",
    )
    // Optional, because every card written before currencies existed has
    // no such key, and only ever one of the two the app knows.
    expect(rules).toContain(
      "(!('currency' in data) || data.currency in ['ARS', 'USD'])",
    )
    const body = rules.slice(rules.indexOf('function isValidCard(data)'))
    const fn = body.slice(0, body.indexOf('}'))
    expect(fn).toContain("data.name.matches('.*\\\\S.*')")
    expect(fn).toContain('data.created_at is timestamp')
  })
})

function ruleFunction(name: string): string {
  const body = rules.slice(rules.indexOf(`function ${name}(`))
  return body.slice(0, body.indexOf('\n    }\n'))
}

describe('firestore.rules renaming a card', () => {
  it("lets a Resumen in any status change only its name, to its card's new name", () => {
    const fn = ruleFunction('isResumenRename')
    expect(fn).toContain("('card_id' in resource.data)")
    expect(fn).not.toContain('status')
    expect(fn).toContain(
      "request.resource.data.diff(resource.data).affectedKeys().hasOnly(['name'])",
    )
    expect(fn).toContain(
      'getAfter(/databases/$(database)/documents/cards/$(resource.data.card_id)).data.name',
    )
    // The dollar bill of the same card is "<card> US$" -- see
    // resumenNameFor. Comparing it to the bare card name refused it, and
    // with it the whole rename. The live rules suite proves both names.
    expect(fn).toContain("resource.data.get('currency', 'ARS') == 'ARS'")
    expect(fn).toContain("cardName + ' US$'")
    expect(rules).toMatch(
      /match \/pendientes\/\{pendienteId\}[\s\S]*allow update: [^;]*isResumenRename\(\)[^;]*;/,
    )
  })
})

describe('renameCard adapter', () => {
  const source = adapterSource.slice(
    adapterSource.indexOf('async renameCard(input)'),
    adapterSource.indexOf('async createCardPurchase(input)'),
  )

  it('rejects a card outside the household before writing', () => {
    expect(source).toMatch(
      /cardSnap\.data\(\)\.household_id !== input\.householdId[\s\S]*throw new CardNotFoundError\(\)/,
    )
    expect(source.indexOf('throw new CardNotFoundError()')).toBeLessThan(
      source.indexOf('writeBatch('),
    )
  })

  it("queries only this household's Resúmenes of the card, so the rules allow the read", () => {
    expect(source).toContain("where('household_id', '==', input.householdId)")
    expect(source).toContain("where('card_id', '==', input.cardId)")
  })

  it('renames the card and every Resumen in one batch, name only', () => {
    expect(source).toContain('batch.update(cardRef, { name: input.name })')
    expect(source).toMatch(
      /for \(const resumen of resumenes\.docs\) \{\s*batch\.update\(resumen\.ref, \{ name: input\.name \}\)/,
    )
    expect(source).toContain('await batch.commit()')
  })
})

describe('firestore.rules card purchases', () => {
  it('lets only household members read and create card purchases, as themselves and unlocked', () => {
    expect(rules).toMatch(
      /match \/card_purchases\/\{purchaseId\} \{\s*\n\s*allow read: if isMemberOf\(resource\.data\.household_id\);\s*\n\s*allow create: if isMemberOf\(request\.resource\.data\.household_id\)\s*\n\s*&& request\.resource\.data\.member_id == request\.auth\.uid\s*\n\s*&& isValidCardPurchase\(request\.resource\.data\)\s*\n\s*&& !\('paid_resumen_ids' in request\.resource\.data\);/,
    )
  })

  it('lets a member repoint, edit or delete a purchase, editing and deleting only while unlocked', () => {
    expect(rules).toMatch(
      /match \/card_purchases\/\{purchaseId\}[\s\S]*?allow update: if isMemberOf\(resource\.data\.household_id\)\s*\n\s*&& \(isPendienteCategoryRepoint\(\) \|\| isValidCardPurchaseEdit\(\) \|\| isCardPurchaseLockChange\(purchaseId\)\);\s*\n\s*allow delete: if isMemberOf\(resource\.data\.household_id\)\s*\n\s*&& isUnlockedCardPurchase\(\);/,
    )
    expect(ruleFunction('isValidCardPurchaseEdit')).toContain(
      'isUnlockedCardPurchase()',
    )
    expect(ruleFunction('isUnlockedCardPurchase')).toContain(
      "resource.data.get('paid_resumen_ids', []).size() == 0",
    )
    expect(adapterSource).toContain(
      "(['expenses', 'pendientes', 'card_purchases'] as const)",
    )
  })

  it('checks cuotas, the cent-per-cuota floor, the date and same-household refs', () => {
    const fn = ruleFunction('isValidCardPurchase')
    expect(fn).toContain('data.cuotas is int')
    expect(fn).toContain('data.cuotas >= 1')
    expect(fn).toContain('data.cuotas <= 24')
    expect(fn).toContain('data.total * 100 >= data.cuotas - 0.5')
    expect(fn).toContain('expenseDateNotInFuture(data.purchase_date)')
    expect(fn).toContain('data.member_id is string')
    expect(fn).toContain(
      'get(/databases/$(database)/documents/cards/$(data.card_id)).data.household_id == data.household_id',
    )
    expect(fn).toContain(
      'get(/databases/$(database)/documents/categories/$(data.category_id)).data.household_id == data.household_id',
    )
  })
})

describe('firestore.rules Resúmenes', () => {
  it('lets a member get a missing Resumen of their own card so the purchase transaction can read it', () => {
    expect(rules).toMatch(
      /allow get: if isSignedIn\(\)\s*\n\s*&& resource == null\s*\n\s*&& isOwnResumenId\(pendienteId\);/,
    )
  })

  it('ties a created Resumen to its id and a card of the same household', () => {
    expect(rules).toContain(
      '? isValidResumen(pendienteId, request.resource.data)',
    )
    const fn = ruleFunction('isValidResumen')
    expect(fn).toContain('resumenCardId(pendienteId) == data.card_id')
    expect(fn).toContain('data.purchase_ids.size() == 1')
    // A Resumen is born owing nothing: what the household has logged is an
    // estimate of a bill that has not arrived.
    expect(fn).toContain('data.expected_amount == null')
    expect(fn).toContain('data.estimated_amount is number')
    expect(fn).toContain(
      "(!('auto_debit' in data) || data.auto_debit == false)",
    )
  })

  it("only lets a purchase move a pending Resumen's amount and purchase list", () => {
    const fn = ruleFunction('isValidResumenUpdate')
    expect(fn).toContain("resource.data.status == 'pending'")
    expect(fn).toContain(".hasOnly(['estimated_amount', 'purchase_ids'])")
    expect(fn).toContain(
      'request.resource.data.purchase_ids.size() == resource.data.purchase_ids.size() + 1',
    )
    expect(fn).toContain(
      'request.resource.data.purchase_ids.hasAll(resource.data.purchase_ids)',
    )
    expect(rules).toContain(
      '|| isValidResumenUpdate() || isValidResumenMarkPaid()',
    )
  })

  it('keeps an edit off the author and the timestamps, and re-validates the whole purchase', () => {
    const fn = ruleFunction('isValidCardPurchaseEdit')
    expect(fn).toContain(
      ".hasOnly(['card_id', 'category_id', 'name', 'total', 'cuotas', 'purchase_date', 'comments', 'currency', 'resumen_shift'])",
    )
    expect(fn).toContain('isValidCardPurchase(request.resource.data)')
  })

  it('lets a Resumen update add one purchase, drop one, or keep the list', () => {
    const fn = ruleFunction('isValidResumenUpdate')
    expect(fn).toContain(
      'request.resource.data.purchase_ids.size() == resource.data.purchase_ids.size() - 1',
    )
    expect(fn).toContain(
      'resource.data.purchase_ids.hasAll(request.resource.data.purchase_ids)',
    )
    expect(fn).toContain(
      '|| request.resource.data.purchase_ids == resource.data.purchase_ids',
    )
  })

  it('reserves Resumen-shaped ids for Resúmenes so no one can squat on a card month', () => {
    expect(rules).toContain(': !isResumenId(pendienteId));')
  })

  // The dollar Resumen of a both-currencies card is the same id plus _USD,
  // so the id pattern and the card-id slice both have to know about it --
  // otherwise rules reject every dollar purchase in production while every
  // test here, which runs against the memory adapter, still passes.
  it('accepts the _USD Resumen id and reads the card id out of either form', () => {
    expect(ruleFunction('isResumenId')).toContain(
      "pendienteId.matches('^.+_[0-9]{4}-[0-9]{2}(_USD)?$')",
    )
    const cardId = ruleFunction('resumenCardId')
    expect(cardId).toContain(
      "pendienteId.matches('^.+_[0-9]{4}-[0-9]{2}_USD$')",
    )
    expect(cardId).toContain('pendienteId[0:pendienteId.size() - 12]')
    expect(cardId).toContain('pendienteId[0:pendienteId.size() - 8]')
  })

  // The adapter writes these; without them in the key list every dollar
  // purchase and every Resumen carrying a currency is refused.
  it('lets a card hold both currencies, and stamps one on purchases and Resúmenes', () => {
    expect(ruleFunction('isValidCard')).toContain(
      "data.currency in ['ARS', 'USD', 'BOTH']",
    )
    const purchase = ruleFunction('isValidCardPurchase')
    expect(purchase).toContain(
      "'comments', 'currency', 'resumen_shift', 'created_at'",
    )
    expect(purchase).toContain(
      "(!('currency' in data) || data.currency in ['ARS', 'USD'])",
    )
    expect(ruleFunction('isValidPendiente')).toContain(
      "(!('currency' in data) || data.currency in ['ARS', 'USD'])",
    )
  })

  it('keeps the generic edit and mark-paid paths off Resúmenes', () => {
    expect(ruleFunction('isValidPendienteUpdate')).toContain(
      "!('card_id' in resource.data)",
    )
    expect(ruleFunction('isValidPendienteMarkPaid')).toContain(
      "!('card_id' in resource.data)",
    )
  })
})

describe('createCardPurchase adapter', () => {
  const source = adapterSource.slice(
    adapterSource.indexOf('async createCardPurchase(input)'),
  )

  it('writes the purchase and its Resúmenes in one transaction', () => {
    expect(source).toMatch(/return runTransaction\(firestore, async \(tx\) =>/)
  })

  it('reads the card and every Resumen before writing, rejecting a paid one', () => {
    const firstWrite = source.indexOf('tx.set(')
    expect(source.indexOf('tx.get(cardRef)')).toBeLessThan(firstWrite)
    expect(source.indexOf('tx.get(cuota.ref)')).toBeLessThan(firstWrite)
    expect(source.indexOf('throw new ResumenAlreadyPaidError')).toBeLessThan(
      firstWrite,
    )
  })

  it('mints the purchase ref outside the transaction callback', () => {
    expect(
      source.indexOf("doc(collection(firestore, 'card_purchases'))"),
    ).toBeLessThan(source.indexOf('runTransaction('))
  })
})

describe('updateCardPurchase and deleteCardPurchase adapters', () => {
  const helper = adapterSource.slice(
    adapterSource.indexOf('async function moveCardPurchaseCuotas('),
    adapterSource.indexOf('export function createFirestoreHouseholdsDb('),
  )

  it('reads the purchase and every Resumen it touches before writing, rejecting a paid one', () => {
    const firstWrite = helper.search(/tx\.(set|update|delete)\(/)
    expect(firstWrite).toBeGreaterThan(0)
    expect(helper.indexOf('tx.get(')).toBeLessThan(firstWrite)
    expect(helper.indexOf('refs.map((ref) => tx.get(ref))')).toBeLessThan(
      firstWrite,
    )
    expect(helper.indexOf('throw new ResumenAlreadyPaidError')).toBeLessThan(
      firstWrite,
    )
  })

  it('reads a purchase the rules refuse (already deleted) as not found', () => {
    expect(helper).toMatch(
      /isFirestorePermissionDenied\(error\)\s*\?\s*new CardPurchaseNotFoundError\(\)/,
    )
  })

  it('deletes a Resumen left with no purchase', () => {
    expect(helper).toMatch(/if \(next === null\) \{\s*tx\.delete\(ref\)/)
  })

  it('runs each in one transaction', () => {
    for (const name of ['updateCardPurchase', 'deleteCardPurchase']) {
      const source = adapterSource.slice(
        adapterSource.indexOf(`async ${name}(input)`),
      )
      expect(source.slice(0, 400)).toContain('runTransaction(firestore')
    }
  })
})

describe('getCardPurchases adapter', () => {
  it('skips an id whose read the rules deny instead of failing the whole Resumen', () => {
    const source = adapterSource.slice(
      adapterSource.indexOf('async getCardPurchases(input)'),
    )
    expect(source).toContain('Promise.allSettled(')
    expect(source).toContain('isFirestorePermissionDenied(result.reason)')
  })
})

describe('listCardPurchasesInMonth adapter', () => {
  it('scopes to the household and the month, newest purchase first', () => {
    expect(adapterSource).toMatch(
      /async listCardPurchasesInMonth\(input\) \{[\s\S]*?collection\(firestore, 'card_purchases'\),\s*where\('household_id', '==', input\.householdId\),[\s\S]*?'purchase_date',\s*'>=',[\s\S]*?where\('purchase_date', '<=',[\s\S]*?orderBy\('purchase_date', 'desc'\),/,
    )
  })

  it('declares the composite index that query needs', () => {
    const purchaseIndex = indexes.indexes.find(
      (index) => index.collectionGroup === 'card_purchases',
    )
    expect(purchaseIndex?.fields).toEqual([
      { fieldPath: 'household_id', order: 'ASCENDING' },
      { fieldPath: 'purchase_date', order: 'DESCENDING' },
    ])
  })
})

describe('createCardPurchase purchase_date', () => {
  it('stores the purchase date at midday, like expense_date', () => {
    expect(adapterSource).toContain(
      'purchase_date: toFirestoreExpenseDate(input.purchaseDate),',
    )
  })
})

describe('firestore.rules paying a Resumen', () => {
  it('lets only a Resumen expense carry a subcategory or a negative price', () => {
    const fn = ruleFunction('isValidExpense')
    expect(fn).toContain(
      '(data.price < 0 && data.price > -1000000000 && isCardResumenExpense(data))',
    )
    expect(fn).toContain(
      '(data.subcategory is string && isCardResumenExpense(data))',
    )
    expect(ruleFunction('isCardResumenExpense')).toContain(
      "('card_id' in get(/databases/$(database)/documents/pendientes/$(data.pendiente_id)).data)",
    )
    // Only inside the commit that pays it.
    expect(ruleFunction('isCardResumenExpense')).toContain(
      "getAfter(/databases/$(database)/documents/pendientes/$(data.pendiente_id)).data.status == 'paid'",
    )
  })

  it('marks a pending Resumen paid with its list of expenses, never before its month', () => {
    const fn = ruleFunction('isValidResumenMarkPaid')
    expect(fn).toContain("resource.data.status == 'pending'")
    expect(fn).toContain("('card_id' in resource.data)")
    expect(fn).toContain(
      ".hasOnly(['status', 'paid_expense_id', 'paid_expense_ids', 'paid_at', 'expected_amount', 'estimated_amount'])",
    )
    // The one place expected_amount is written: a card bill is an estimate
    // until it is paid.
    expect(fn).toContain('request.resource.data.expected_amount is number')
    expect(fn).toContain('request.resource.data.expected_amount > 0')
    expect(fn).toContain(
      'request.resource.data.paid_expense_id == request.resource.data.paid_expense_ids[0]',
    )
    expect(fn).toContain(
      "request.time > resource.data.due_date - duration.value(10, 'd')",
    )
    expect(fn).toContain(
      'existsAfter(/databases/$(database)/documents/expenses/$(request.resource.data.paid_expense_id))',
    )
  })

  it('clears paid_expense_ids when undoing', () => {
    expect(ruleFunction('isValidPendienteUnmarkPaid')).toContain(
      "request.resource.data.get('paid_expense_ids', []) == []",
    )
  })

  it('locks a purchase only with a Resumen paid in the same commit, and unlocks it only once that Resumen is pending', () => {
    const fn = ruleFunction('isCardPurchaseLockChange')
    expect(fn).toContain(".hasOnly(['paid_resumen_ids'])")
    expect(fn).toContain(
      'isPaidResumenOf(after.removeAll(before)[0], purchaseId)',
    )
    expect(fn).toContain('isUnpaidResumen(before.removeAll(after)[0])')
    expect(ruleFunction('isUnpaidResumen')).toContain(
      '!existsAfter(/databases/$(database)/documents/pendientes/$(resumenId))',
    )
    const paid = ruleFunction('isPaidResumenOf')
    expect(paid).toContain(".data.status == 'paid'")
    expect(paid).toContain('.data.purchase_ids.hasAny([purchaseId])')
  })
})

describe('markResumenPaid adapter', () => {
  const source = adapterSource.slice(
    adapterSource.indexOf('async markResumenPaid(input)'),
    adapterSource.indexOf('async listCards(input)'),
  )

  it('attributes the expenses to the signed-in member', () => {
    expect(source).toContain(
      'const memberId = await awaitAuthenticatedUserId(firestore)',
    )
    expect(source).not.toMatch(/memberId: input\.memberId/)
  })

  it('reads the Resumen, its purchases and their categories before any write, in one transaction', () => {
    expect(source).toContain('return runTransaction(firestore, async (tx) =>')
    const firstWrite = source.search(/tx\.(set|update|delete)\(/)
    expect(source.indexOf('tx.get(resumenRef)')).toBeLessThan(firstWrite)
    expect(
      source.indexOf("tx.get(doc(firestore, 'card_purchases', id))"),
    ).toBeLessThan(firstWrite)
    expect(
      source.indexOf("tx.get(doc(firestore, 'categories', id))"),
    ).toBeLessThan(firstWrite)
    expect(source.indexOf('throw new ResumenAlreadyPaidError')).toBeLessThan(
      firstWrite,
    )
  })

  it('marks the Resumen paid and locks each of its purchases', () => {
    expect(source).toMatch(
      /tx\.update\(resumenRef, \{\s*status: 'paid',(\s*\/\/[^\n]*)*\s*expected_amount: input\.amountPaid,\s*estimated_amount: resumen\.estimatedAmount \?\? 0,\s*paid_expense_id: paidExpenseIds\[0\] \?\? null,\s*paid_expense_ids: paidExpenseIds,/,
    )
    expect(source).toContain(
      'paid_resumen_ids: [...purchase.paidResumenIds, resumen.id],',
    )
  })

  it('rejects editing a locked purchase before touching any Resumen', () => {
    const helper = adapterSource.slice(
      adapterSource.indexOf('async function moveCardPurchaseCuotas('),
    )
    expect(helper.indexOf('throw new CardPurchaseLockedError()')).toBeLessThan(
      helper.indexOf('refs.map((ref) => tx.get(ref))'),
    )
  })
})

// The other half of the same drift, and the one that actually shipped
// twice: a field the app writes that the rules' `hasOnly` does not list is
// refused in production and nowhere else, because every other test runs
// against the in-memory adapter, which has no rules.
//
// The converters are the single source of truth for what a document is
// made of, so this asks them rather than restating a list by hand: add a
// field to one and this fails until the rules know about it.
describe('every field the converters write is a field the rules allow', () => {
  function allowedKeys(fn: string): readonly string[] {
    const body = ruleFunction(fn)
    const list = body.slice(body.indexOf('hasOnly(['), body.indexOf('])'))
    return [...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1] ?? '')
  }

  it('for an expense', () => {
    const written = Object.keys(
      expenseToDocument({
        householdId: 'h',
        categoryId: 'c',
        memberId: 'm',
        authorDisplayName: 'Ada',
        name: 'Pizza',
        price: 10,
        comments: '',
        expenseDate: new Date(),
        pendienteId: null,
        isService: false,
        subcategory: null,
        currency: 'ARS',
        paymentMethodId: null,
        createdAt: new Date(),
      }),
    )

    expect(allowedKeys('isValidExpense')).toEqual(
      expect.arrayContaining(written),
    )
  })

  it('for a pendiente', () => {
    const written = Object.keys(
      pendienteToDocument({
        householdId: 'h',
        categoryId: 'c',
        name: 'Luz',
        dueDate: new Date(),
        expectedAmount: 100,
        recurring: true,
        autoDebit: false,
        paymentMethodId: null,
        status: 'pending',
        paidExpenseId: null,
        paidAt: null,
        createdAt: new Date(),
        currency: 'ARS',
      }),
    )

    expect(allowedKeys('isValidPendiente')).toEqual(
      expect.arrayContaining(written),
    )
  })

  it('for a category', () => {
    const written = Object.keys(
      categoryToDocument({
        householdId: 'h',
        name: 'Comida',
        color: '#4e4c56',
        monthlyBudget: 0,
        createdAt: new Date(),
      }),
    )

    expect(allowedKeys('isValidCategory')).toEqual(
      expect.arrayContaining(written),
    )
  })
})
