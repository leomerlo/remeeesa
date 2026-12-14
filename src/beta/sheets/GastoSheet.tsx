import { Banknote } from 'lucide-react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import type { Card as PaymentMethod, CardPurchase } from '@/lib/cards'
import {
  convertCardPurchaseToExpense,
  createCardPurchase,
  deleteCardPurchase,
  updateCardPurchase,
} from '@/lib/cards'
import type { Category, Expense } from '@/lib/expenses'
import {
  createExpense,
  deleteExpense,
  findOrCreateCategory,
  updateExpense,
} from '@/lib/expenses'
import {
  convertExpenseToPendiente,
  setPendienteRecurrence,
  unmarkPendientePaid,
} from '@/lib/pendientes'
import { createPendiente, markPendientePaid } from '@/lib/pendientes'
import type { Pendiente } from '@/lib/pendientes'
import { markPendientePaidWithCard } from '@/lib/cards'
import type { Currency } from '@/lib/money'
import { CardBrandMark } from '../CardBrandMark'
import { DangerAction, Sheet, SheetFoot } from '../Sheet'
import { useSave } from '../useSave'
import { kindOf } from '../format'
import type { BetaSession } from '../data'
import {
  DateField,
  MoneyRow,
  PickField,
  CategoryField,
  SelectField,
  TextField,
  Toggle,
  moneyIsValid,
  moneyValue,
} from '../fields'

// Adding and editing a gasto, with the v1's own rules.
//
// The one that matters: choosing a credit card does not record a gasto at
// all. It records a purchase on that card, which arrives as money only
// when the card's Resumen is paid. That is why the method is a list of
// consequences rather than a dropdown of names -- the choice changes what
// the app writes, and a dropdown hides that.
export type GastoDraft = {
  readonly name: string
  readonly amount: string
  readonly currency: Currency
  readonly categoryId: string
  // A category nobody has yet, named here rather than created here: the
  // save resolves it with findOrCreateCategory, so abandoning the form
  // leaves nothing behind. Empty whenever an existing one is chosen, and
  // the two are never both set.
  readonly categoryName: string
  readonly date: string
  // '' is cash, the method every household has without creating it.
  readonly methodId: string
  readonly cuotas: string
  readonly comments: string
  // The v1's two questions, which between them decide what gets written:
  // a one-off already paid is a gasto, and anything else is a bill of the
  // month -- created, and settled on the spot if it was already paid.
  readonly recurring: boolean
  readonly autoDebit: boolean
  readonly paid: boolean
}

function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${String(date.getFullYear())}-${month}-${day}`
}

// Midday rather than midnight: a date read back out of the input is local,
// and a midnight that drifts an hour lands on the day before.
function dayFromIso(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1, 12)
}

export function draftFromExpense(
  expense: Expense | null,
  fallbackCategoryId: string,
  today: Date,
): GastoDraft {
  if (expense === null) {
    return {
      name: '',
      amount: '',
      currency: 'ARS',
      categoryId: fallbackCategoryId,
      categoryName: '',
      date: isoDay(today),
      methodId: '',
      cuotas: '1',
      comments: '',
      // A gasto is a one-off already paid: that is what anotar un gasto
      // means, and the two switches are there for when it is not.
      recurring: false,
      autoDebit: false,
      paid: true,
    }
  }
  return {
    name: expense.name,
    amount: String(expense.price),
    currency: expense.currency,
    categoryId: expense.categoryId,
    categoryName: '',
    date: isoDay(expense.expenseDate),
    methodId: expense.paymentMethodId ?? '',
    cuotas: '1',
    comments: expense.comments,
    // What it already is, so the same three questions can be re-answered
    // rather than asked again from scratch. A gasto that reaches this
    // form is money that has left and does not come back every month --
    // a recurring one is a servicio and is edited as one.
    recurring: expense.isService,
    autoDebit: false,
    paid: true,
  }
}

// A consumo's own answers. The two switches belong to the cuenta behind
// it, when there is one -- a consumo carries no "todos los meses" of its
// own -- so a caller that knows the cuenta hands it over.
//
// Without it they came up off, and saving a servicio's consumo from a
// Resumen turned "todos los meses" off on a cuenta that had it on: the
// servicio quietly became a one-off. The form has to show what the cuenta
// actually says before it is allowed to write it back.
export function draftFromPurchase(
  purchase: CardPurchase,
  bill: Pendiente | null = null,
): GastoDraft {
  return {
    name: purchase.name,
    amount: String(purchase.total),
    currency: purchase.currency,
    categoryId: purchase.categoryId,
    categoryName: '',
    date: isoDay(purchase.purchaseDate),
    methodId: purchase.cardId,
    cuotas: String(purchase.cuotas),
    comments: purchase.comments,
    recurring: bill?.recurring ?? false,
    autoDebit: bill?.autoDebit ?? false,
    paid: true,
  }
}

export function GastoSheet({
  open,
  onClose,
  session,
  expense,
  purchase = null,
  billId: linkedBillId = null,
  bill = null,
  categories,
  methods,
  today,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly session: BetaSession
  // Null when adding.
  readonly expense: Expense | null
  // The bill this record pays, when the screen that opened the sheet
  // knows of one. The link lives on the bill (paidPurchaseId) and the
  // record only carries a copy of it, which every consumo written before
  // that copy existed is missing -- so the screen's answer wins. Without
  // it an old servicio payment looked like a loose consumo, and saying
  // "todos los meses" on it wrote a second bill beside the one that was
  // already there: "lo paso a tarjeta y se me duplicó".
  readonly billId?: string | null
  // And the bill itself, when the screen has it. Only its two switches
  // are read from it -- everything else on a settled cuenta is the
  // payment's to say -- but they cannot be guessed, and guessing them
  // wrong rewrites the cuenta.
  readonly bill?: Pendiente | null
  // Set when what is being edited is a consumo on a credit card rather than
  // a gasto. It is the same form -- a consumo is a gasto that has not
  // happened to the month yet -- so the fields, the validation and the lock
  // are written once.
  readonly purchase?: CardPurchase | null
  readonly categories: readonly Category[]
  readonly methods: readonly PaymentMethod[]
  readonly today: Date
}): ReactElement {
  const [draft, setDraft] = useState<GastoDraft>(() =>
    purchase === null
      ? draftFromExpense(expense, categories[0]?.id ?? '', today)
      : draftFromPurchase(purchase, bill),
  )
  const save = useSave(onClose)
  const set = <K extends keyof GastoDraft>(
    key: K,
    value: GastoDraft[K],
  ): void => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  // Asked whatever the answer to "Ya lo pagué" is, because a bill has an
  // answer too: the bank debits the luz from one particular card every
  // month. What changes is what it means -- what this was paid with, or
  // what it is going to be paid with.
  const chosen = methods.find((candidate) => candidate.id === draft.methodId)
  // Only what has already been paid decides what gets written now: a
  // credit card books a consumo, and nothing can be a consumo before it
  // is bought.
  const method = draft.paid ? chosen : undefined
  // Only a credit method changes what gets written. The rest are labels on
  // money that has already gone.
  const onCredit = method?.kind === 'credito'
  const named = draft.name.trim() !== ''
  // A bill that has not been paid may not have a figure yet -- the light
  // bill arrives when it arrives -- and that is the one case where the
  // amount can be left empty. The v1 draws the line in the same place.
  const needsAmount = draft.paid || onCredit
  const priced = moneyIsValid(draft.amount, { required: needsAmount })
  const blocked =
    !named ||
    !priced ||
    (draft.categoryId === '' && draft.categoryName.trim() === '')
  // What is missing, said only once they have started filling it in. A
  // form that opens already complaining is telling somebody off for not
  // having typed yet -- the empty form is its own explanation, and the
  // save button is held shut anyway. The category does not count: it
  // comes already chosen, so it would make every form start out guilty.
  const started = named || draft.amount.trim() !== ''
  const householdId = session.householdId ?? ''
  const memberId = session.userId ?? ''
  const author = session.displayName ?? 'Alguien'

  // The only reason this form refuses to save: the household has not
  // finished loading, so there is nowhere to write yet.
  const locked: string | null =
    householdId === '' || memberId === ''
      ? 'Todavía estamos leyendo el hogar. Probá de nuevo en un segundo.'
      : null

  // Every way this household pays, each with its own mark, and the same
  // list every time this form opens. Efectivo is the one nobody creates,
  // so it is written in here rather than read.
  //
  // It used to be three different lists -- no credit when editing a
  // gasto, only credit when editing a consumo, cash and debit when
  // anotando -- so the same form asked a different question depending on
  // what it had been opened on. "Nada tiene que cambiar, todos los
  // modales en todos los casos deben de ser iguales." The answers decide
  // what gets written; the questions are always these.
  const methodOptions = [
    { value: '', k: 'Efectivo o transferencia', mark: <Banknote /> },
    ...methods.map((candidate) => ({
      value: candidate.id,
      k: candidate.name,
      ...(candidate.kind === 'efectivo' ? {} : { v: kindOf(candidate.kind) }),
      mark: <CardBrandMark brand={candidate.brand} />,
    })),
  ]

  // Under the method, and only when picking it means something more than a
  // label: what a bill is going to be paid with.
  const methodSays = draft.paid
    ? null
    : draft.autoDebit
      ? 'De acá lo va a debitar el banco cuando venza.'
      : 'Lo que va a venir propuesto cuando lo marques como pagado.'

  // Under the amount, and only when there is something to say about it.
  const amountSays =
    draft.currency === 'USD'
      ? 'En dólares: se anota y se muestra, pero no entra en el presupuesto en pesos.'
      : draft.paid
        ? null
        : 'Si todavía no sabés cuánto, dejalo vacío.'

  // What the answers add up to, which is the only thing that decides
  // what gets written. The form asks the same questions whatever it was
  // opened on, and they can describe three things:
  //
  //   un servicio -- viene todos los meses, o todavía se debe: a
  //                  Pendiente, saldado en el acto si ya se pagó.
  //   un consumo  -- pagado, una vez, con una tarjeta de crédito: no es
  //                  plata de este mes, va al resumen de esa tarjeta.
  //   un gasto    -- pagado, una vez, con cualquier otra cosa.
  //
  // What the record already is only decides whether the save edits it
  // where it is or lo vuelve a escribir con la otra forma y borra el
  // anterior. Per direct feedback, after this form had grown three
  // different versions of itself: "nada tiene que cambiar, todos los
  // modales en todos los casos deben de ser iguales".
  const onSave = (): void => {
    save.run(async () => {
      const amount = moneyValue(draft.amount)
      const date = dayFromIso(draft.date)
      const methodId = draft.methodId === '' ? null : draft.methodId
      // A name typed into the category box becomes a category here and
      // nowhere earlier -- one lookup, before any of the branches below,
      // so every one of them is given an id that exists.
      const categoryId =
        draft.categoryName.trim() === ''
          ? draft.categoryId
          : (
              await findOrCreateCategory({
                db: session.db,
                householdId,
                name: draft.categoryName.trim(),
              })
            ).id
      const wantsBill = draft.recurring || !draft.paid
      const wantsConsumo = !wantsBill && onCredit && method !== undefined

      // Settling a bill that was already paid when it was written down.
      // With a credit card that is not money leaving today: it goes onto
      // the card and arrives in its Resumen, so it books a consumo and no
      // gasto at all. Everything else has already left the account.
      const settle = async (pendienteId: string): Promise<unknown> => {
        if (onCredit && method !== undefined) {
          return markPendientePaidWithCard({
            db: session.db,
            householdId,
            pendienteId,
            cardId: method.id,
            memberId,
            authorDisplayName: author,
            finalAmount: amount,
            cuotas: Number(draft.cuotas),
            paymentDate: date,
            currency: draft.currency,
          })
        }
        return markPendientePaid({
          db: session.db,
          householdId,
          pendienteId,
          memberId,
          authorDisplayName: author,
          finalAmount: amount,
          paymentDate: date,
          paymentMethodId: methodId,
        })
      }

      // isService: left exactly as it was found on a gasto that stands on
      // its own, because a conversion writes it on the record it builds.
      // On the payment of a bill there is no conversion -- the switches are
      // the whole answer and nothing else was writing it -- so that case
      // passes what the bill now says. See the billId branch.
      const editExpense = async (
        expenseId: string,
        isService = expense?.isService ?? false,
      ): Promise<unknown> =>
        updateExpense({
          db: session.db,
          householdId,
          expenseId,
          name: draft.name.trim(),
          price: amount,
          categoryId,
          comments: draft.comments,
          expenseDate: date,
          isService,
          currency: draft.currency,
          paymentMethodId: methodId,
        })

      const bookConsumo = async (cardId: string): Promise<unknown> =>
        createCardPurchase({
          db: session.db,
          householdId,
          cardId,
          categoryId,
          memberId,
          authorDisplayName: author,
          name: draft.name.trim(),
          total: amount,
          cuotas: Number(draft.cuotas),
          purchaseDate: date,
          comments: draft.comments,
          currency: draft.currency,
        })

      const openBill = async (): Promise<Pendiente> =>
        createPendiente({
          db: session.db,
          householdId,
          categoryId,
          name: draft.name.trim(),
          dueDate: date,
          expectedAmount: draft.amount.trim() === '' ? null : amount,
          recurring: draft.recurring,
          autoDebit: draft.autoDebit,
          // What it is paid with, which on a débito automático is the
          // card the bank takes it from.
          paymentMethodId: methodId,
          currency: draft.currency,
        })

      // The bill behind this record, when it has one: what is open is a
      // servicio's payment, whether that payment was cash (an Expense) or
      // a card (a CardPurchase). The bill is the record then, so the
      // answers go to the bill and the payment is only re-pointed.
      const billId =
        linkedBillId ?? purchase?.pendienteId ?? expense?.pendienteId ?? null
      if (billId !== null) {
        const paidWith =
          purchase !== null
            ? purchase.cardId
            : (expense?.paymentMethodId ?? null)
        // Before the payment, not after it. markPendientePaid stamps the
        // gasto it writes with whatever the bill says at that moment, so
        // re-settling first and saving the switch afterwards wrote a fresh
        // gasto with the old answer on it -- the money changed method and
        // stopped being a servicio in the same save.
        const edited = await setPendienteRecurrence({
          db: session.db,
          householdId,
          pendienteId: billId,
          recurring: draft.recurring,
          autoDebit: draft.autoDebit,
        })
        if (!draft.paid) {
          // Undoing the payment takes its gasto -- or its consumo -- with
          // it, and leaves the bill owed again.
          await unmarkPendientePaid({
            db: session.db,
            householdId,
            pendienteId: billId,
          })
        } else if (paidWith !== methodId) {
          await unmarkPendientePaid({
            db: session.db,
            householdId,
            pendienteId: billId,
          })
          await settle(billId)
        } else if (expense !== null) {
          // What the bill now says, not what the gasto said before: turning
          // "todos los meses" on from this form set the flag on the bill
          // and left its payment unmarked, so the payment stayed in Gastos.
          // Per direct feedback: "le puse todos los meses, y no se pasa a
          // servicios".
          await editExpense(expense.id, draft.recurring)
        } else if (purchase !== null) {
          // The consumo of a cuenta paid with the card.
          //
          // Only the two switches used to be saved here, and the rest of
          // the form was dropped without a word: a line of a Resumen
          // opened, took a corrected amount, closed, and changed nothing.
          // It went unnoticed because Gastos does not list these -- they
          // belong to Servicios -- so until a Resumen's line opened this
          // form, nothing ever reached this branch with a consumo.
          //
          // The consumo is where the figure belongs. A paid cuenta's own
          // estimate is frozen on purpose, and both screens now read the
          // payment for what it came to, so writing it here is what makes
          // the correction show in Servicios as well.
          await updateCardPurchase({
            db: session.db,
            householdId,
            purchaseId: purchase.id,
            cardId: draft.methodId,
            categoryId,
            name: draft.name.trim(),
            total: amount,
            cuotas: Number(draft.cuotas),
            purchaseDate: date,
            comments: draft.comments,
            currency: draft.currency,
          })
        }
        return edited
      }

      if (purchase !== null) {
        if (wantsBill) {
          const created = await openBill()
          if (draft.paid) await settle(created.id)
          await deleteCardPurchase({
            db: session.db,
            householdId,
            purchaseId: purchase.id,
          })
          return created
        }
        if (wantsConsumo) {
          return updateCardPurchase({
            db: session.db,
            householdId,
            purchaseId: purchase.id,
            cardId: draft.methodId,
            categoryId,
            name: draft.name.trim(),
            total: amount,
            cuotas: Number(draft.cuotas),
            purchaseDate: date,
            comments: draft.comments,
            currency: draft.currency,
          })
        }
        // Off the card: the same money becomes an ordinary gasto of the
        // month it was made in, and its cuotas leave the Resúmenes they
        // were in. See convertCardPurchaseToExpense.
        return convertCardPurchaseToExpense({
          db: session.db,
          householdId,
          purchaseId: purchase.id,
          categoryId,
          name: draft.name.trim(),
          price: amount,
          comments: draft.comments,
          expenseDate: date,
          memberId,
          authorDisplayName: author,
          currency: draft.currency,
          paymentMethodId: methodId,
        })
      }

      if (expense !== null) {
        if (wantsBill) {
          // The edits go in first, so the bill the conversion builds
          // carries them.
          await editExpense(expense.id)
          return convertExpenseToPendiente({
            db: session.db,
            householdId,
            expenseId: expense.id,
            recurring: draft.recurring,
            autoDebit: draft.autoDebit,
            markPaid: draft.paid,
            memberId,
            authorDisplayName: author,
          })
        }
        if (wantsConsumo && method !== undefined) {
          // Onto the card: it stops being money of this month and starts
          // being a cuota of that card's Resumen. Written before the
          // gasto is removed, so an interrupted save leaves it twice
          // rather than losing it.
          const created = await bookConsumo(method.id)
          await deleteExpense({
            db: session.db,
            householdId,
            expenseId: expense.id,
          })
          return created
        }
        return editExpense(expense.id)
      }

      if (wantsBill) {
        const created = await openBill()
        if (!draft.paid) return created
        await settle(created.id)
        return created
      }
      if (wantsConsumo && method !== undefined) {
        return bookConsumo(method.id)
      }
      return createExpense({
        db: session.db,
        householdId,
        categoryId,
        memberId,
        authorDisplayName: author,
        name: draft.name.trim(),
        price: amount,
        comments: draft.comments,
        expenseDate: date,
        currency: draft.currency,
        paymentMethodId: methodId,
      })
    })
  }

  return (
    <Sheet
      title={title(expense, purchase)}
      open={open}
      onClose={onClose}
      footer={
        <SheetFoot
          label={expense === null && purchase === null ? 'Anotar' : 'Guardar'}
          saving={save.saving}
          blocked={blocked}
          locked={locked}
          failed={save.failed}
          onSave={onSave}
        />
      }
    >
      <TextField
        label="¿Qué fue?"
        value={draft.name}
        onChange={(next) => set('name', next)}
        placeholder="Super, nafta, cumpleaños…"
      />
      {/* Before the amount, because it is the answer that decides what the
          amount is: on a credit card it is not money leaving this month at
          all. A dropdown with each method's own logo rather than a column
          of big radios -- the list was taking more of the form than the
          figure was, and a card is recognised by its logo before its name
          is read. */}
      <PickField
        label={draft.paid ? '¿Con qué lo pagaron?' : '¿Con qué se paga?'}
        value={draft.methodId}
        onChange={(next) => set('methodId', next)}
        options={methodOptions}
        {...(methodSays === null ? {} : { hint: methodSays })}
      />
      {onCredit ? (
        <SelectField
          label="En cuántas cuotas"
          value={draft.cuotas}
          onChange={(next) => set('cuotas', next)}
          hint="Cada cuota cae en un resumen distinto, uno por mes."
          options={[1, 2, 3, 6, 9, 12, 18, 24].map((count) => ({
            value: String(count),
            label: count === 1 ? 'Un solo pago' : `${String(count)} cuotas`,
          }))}
        />
      ) : null}
      <MoneyRow
        label={draft.paid ? 'Cuánto' : 'Cuánto va a ser'}
        amount={draft.amount}
        onAmount={(next) => set('amount', next)}
        currency={draft.currency}
        onCurrency={(next) => set('currency', next as Currency)}
        currencies={[
          { value: 'ARS', label: '$' },
          { value: 'USD', label: 'US$' },
        ]}
        {...(amountSays === null ? {} : { hint: amountSays })}
      />
      <CategoryField
        label="Categoría"
        value={draft.categoryId}
        newName={draft.categoryName}
        onPick={(next) => set('categoryId', next)}
        onName={(next) => set('categoryName', next)}
        categories={categories}
      />
      <DateField
        label={draft.paid ? 'Cuándo' : 'Cuándo vence'}
        value={draft.date}
        onChange={(next) => set('date', next)}
      />
      {/* The three questions that decide what this becomes -- asked when
          anotando algo nuevo and asked again when editing it, because
          the answer is exactly what somebody comes back to change: a
          servicio anotado como gasto is fixed here, by saying yes.
          Turning one into the other is a conversion rather than an edit,
          and the save does it; the form has no business hiding the
          question over it.

          Asked on a credit card too: what the card changes is how it is
          paid, not what it is. "Si pongo crédito no me aparece el Ya lo
          pagué, débito automático o recurrente. ¿Por qué?" -- there was
          no reason, and Netflix on the Visa every month is exactly the
          thing the three of them describe. */}
      <>
        <Toggle
          k="Ya lo pagué"
          v="Si no, queda esperando en Servicios con esa fecha de vencimiento."
          checked={draft.paid}
          onChange={(next) => {
            setDraft((current) => ({ ...current, paid: next }))
          }}
        />
        <Toggle
          k="Todos los meses"
          v="Se vuelve a crear solo cuando arranca el mes siguiente."
          checked={draft.recurring}
          onChange={(next) => {
            // Switching it off takes the bank's debit with it, or it
            // would come back the moment it is switched on again.
            setDraft((current) => ({
              ...current,
              recurring: next,
              autoDebit: next ? current.autoDebit : false,
            }))
          }}
        />
        <Toggle
          k="Débito automático"
          v="Lo debita el banco en la fecha. No hace falta marcarlo como pagado: se salda solo cuando pasa el vencimiento."
          checked={draft.autoDebit}
          disabled={!draft.recurring}
          onChange={(next) => set('autoDebit', next)}
        />
      </>
      {blocked && started ? (
        <p className="fproblem" role="alert">
          {!named
            ? 'Falta decir qué fue.'
            : !priced
              ? 'Falta cuánto, y tiene que ser un número mayor que cero.'
              : 'Falta elegir una categoría.'}
        </p>
      ) : null}
      {purchase === null ? null : (
        <DangerAction
          label="Borrar este consumo"
          saving={save.saving}
          locked={locked}
          onPress={() => {
            save.run(() =>
              deleteCardPurchase({
                db: session.db,
                householdId,
                purchaseId: purchase.id,
              }),
            )
          }}
        />
      )}
      {expense === null ? null : (
        <DangerAction
          label="Borrar este gasto"
          saving={save.saving}
          locked={locked}
          onPress={() => {
            save.run(() =>
              deleteExpense({
                db: session.db,
                householdId,
                expenseId: expense.id,
              }),
            )
          }}
        />
      )}
    </Sheet>
  )
}

// A consumo and a gasto are the same form, and the title is where it says
// which one you are looking at.
function title(expense: Expense | null, purchase: CardPurchase | null): string {
  if (purchase !== null) return 'Editar el consumo'
  return expense === null ? 'Anotar un gasto' : 'Editar el gasto'
}
