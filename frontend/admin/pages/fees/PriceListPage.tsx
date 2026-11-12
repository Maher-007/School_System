/**
 * The price list: what the school charges, to whom, and how often.
 *
 * A fee applies to a pupil when everything it names matches them (level,
 * year group, boarders or day pupils, new pupils only); what it leaves out
 * means "anyone". Once a bill carrying a price is issued, that price is
 * fixed: to charge something different, add a new fee and switch the old
 * one off, so every issued bill still says what it said.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { ApiError } from '../../../src/api/errors';
import { Dialog } from '../../../src/components/Dialog';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  Table,
  TextInput,
  td,
  th,
} from '../../../src/components/ui';
import { formatMoney, moneyInput, parseMoney } from '../../../src/lib/money';
import { useLevels, useYearGroups, useYears } from '../../../src/lib/lookups';

type Item = Schemas['FeeItemOut'];

const FREQUENCIES = [
  ['PER_PERIOD', 'Every term'],
  ['PER_YEAR', 'Once a year'],
  ['ONE_TIME', 'Once only'],
] as const;

const BOARDING = [
  ['ALL', 'Every pupil'],
  ['BOARDERS', 'Boarders'],
  ['DAY_STUDENTS', 'Day pupils'],
] as const;

function useCategories() {
  return useQuery({ queryKey: ['fee-categories'], queryFn: () => call(() => api.GET('/api/v1/fee-categories')) });
}

export function PriceListPage() {
  const levels = useLevels();
  const years = useYears();
  const yearGroups = useYearGroups();
  const categories = useCategories();
  const [levelId, setLevelId] = useState('');
  const [showOff, setShowOff] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const items = useQuery({
    queryKey: ['fee-items', showOff],
    queryFn: () => call(() => api.GET('/api/v1/fee-items', { params: { query: { includeInactive: showOff } } })),
  });

  const list = (items.data?.data ?? []).filter((i) => !levelId || i.levelId === levelId || i.levelId === null);
  const name = <T extends { id: string; name: string }>(rows: T[] | undefined, id: string | null) =>
    rows?.find((r) => r.id === id)?.name;
  const who = (i: Item) =>
    [
      name(levels.data?.data, i.levelId) ?? 'Every level',
      name(yearGroups.data?.data, i.yearGroupId),
      i.boardingApplicability !== 'ALL' && BOARDING.find(([v]) => v === i.boardingApplicability)?.[1],
      i.newStudentsOnly && 'new pupils only',
      i.academicYearId && `${name(years.data?.data, i.academicYearId) ?? 'one year'} only`,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Price list"
        description="What each pupil is charged. A price on an issued bill is fixed: to change it, add a new fee and switch the old one off."
        actions={<Button onClick={() => setAdding(true)}>Add a fee</Button>}
      />
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="w-56">
          <SelectInput label="Level" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
            <option value="">Every level</option>
            {levels.data?.data.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </SelectInput>
        </div>
        <Checkbox label="Show fees that are switched off" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />
      </div>

      {items.isPending && <Loading />}
      <ErrorNotice error={items.error} onRetry={() => items.refetch()} />
      {items.data && list.length === 0 && (
        <EmptyState title="No fees yet">Add the school’s fees, then prepare each term’s bills from them.</EmptyState>
      )}
      {list.length > 0 && (
        <Card>
          <Table
            head={
              <tr>
                <th className={th}>Fee</th>
                <th className={th}>Charged to</th>
                <th className={th}>How often</th>
                <th className={`${th} text-right`}>Amount</th>
                <th className={th}>
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            }
          >
            {list.map((i) => (
              <tr key={i.id} className={i.isActive ? '' : 'text-slate-400'}>
                <td className={td}>
                  <span className="font-medium">{i.name}</span>{' '}
                  {!i.isMandatory && <Badge>Optional</Badge>} {!i.isActive && <Badge status="CANCELLED">Off</Badge>}
                  <span className="block text-xs text-slate-500">
                    {name(categories.data?.data, i.feeCategoryId)}
                  </span>
                </td>
                <td className={`${td} text-xs`}>{who(i)}</td>
                <td className={td}>{FREQUENCIES.find(([v]) => v === i.frequency)?.[1]}</td>
                <td className={`${td} text-right font-semibold tabular-nums`}>{formatMoney(i.amountMinor, i.currency)}</td>
                <td className={`${td} text-right`}>
                  <Button variant="ghost" onClick={() => setEditing(i)} aria-label={`Change ${i.name}`}>
                    Change
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      )}

      <Dialog open={adding} title="Add a fee" onClose={() => setAdding(false)} wide>
        {adding && <AddFee categories={categories.data?.data ?? []} onDone={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={editing !== null} title={`Change ${editing?.name ?? 'fee'}`} onClose={() => setEditing(null)}>
        {editing && <EditFee item={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}

function AddFee({ categories, onDone }: { categories: Schemas['CategoryOut'][]; onDone: () => void }) {
  const queryClient = useQueryClient();
  const levels = useLevels();
  const years = useYears();
  const yearGroups = useYearGroups();
  const [form, setForm] = useState({
    feeCategoryId: '',
    name: '',
    amount: '',
    frequency: 'PER_PERIOD',
    levelId: '',
    yearGroupId: '',
    academicYearId: '',
    boardingApplicability: 'ALL',
    newStudentsOnly: false,
    optional: false,
  });
  const amountMinor = parseMoney(form.amount);
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/fee-items', {
          body: {
            feeCategoryId: form.feeCategoryId,
            name: form.name.trim(),
            amountMinor: amountMinor ?? 0,
            frequency: form.frequency as Schemas['CreateFeeItem']['frequency'],
            levelId: form.levelId || null,
            yearGroupId: form.yearGroupId || null,
            academicYearId: form.academicYearId || null,
            boardingApplicability: form.boardingApplicability as Schemas['CreateFeeItem']['boardingApplicability'],
            newStudentsOnly: form.newStudentsOnly,
            isMandatory: !form.optional,
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fee-items'] });
      onDone();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value, ...(key === 'levelId' ? { yearGroupId: '' } : {}) }));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectInput label="Kind of fee" required value={form.feeCategoryId} onChange={set('feeCategoryId')}>
          <option value="">Choose…</option>
          {categories
            .filter((c) => c.isActive)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </SelectInput>
        <TextInput label="Name on the bill" required value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
        <TextInput
          label="Amount (GH₵)"
          required
          inputMode="decimal"
          value={form.amount}
          onChange={set('amount')}
          error={form.amount && amountMinor === null ? 'Give an amount like 1500 or 1,500.00' : error?.fieldError('amountMinor')}
        />
        <SelectInput label="How often" value={form.frequency} onChange={set('frequency')}>
          {FREQUENCIES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Level" value={form.levelId} onChange={set('levelId')}>
          <option value="">Every level</option>
          {levels.data?.data.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Year group" value={form.yearGroupId} onChange={set('yearGroupId')} disabled={!form.levelId}>
          <option value="">Every year group</option>
          {yearGroups.data?.data
            .filter((g) => g.levelId === form.levelId)
            .map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
        </SelectInput>
        <SelectInput label="Charged to" value={form.boardingApplicability} onChange={set('boardingApplicability')}>
          {BOARDING.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="School year" value={form.academicYearId} onChange={set('academicYearId')}>
          <option value="">Every year</option>
          {years.data?.data.map((y) => (
            <option key={y.id} value={y.id}>
              {y.name} only
            </option>
          ))}
        </SelectInput>
      </div>
      <Checkbox
        label="New pupils only"
        hint="Pupils admitted this school year, such as an admission fee."
        checked={form.newStudentsOnly}
        onChange={(e) => setForm((f) => ({ ...f, newStudentsOnly: e.target.checked }))}
      />
      <Checkbox
        label="Optional"
        hint="Listed on the bill, but charged only when a parent asks for it, such as an excursion."
        checked={form.optional}
        onChange={(e) => setForm((f) => ({ ...f, optional: e.target.checked }))}
      />
      <ErrorNotice error={create.error} shownFields={['name', 'amountMinor']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={create.isPending} disabled={!form.feeCategoryId || amountMinor === null}>
          Add the fee
        </Button>
      </div>
    </form>
  );
}

function EditFee({ item, onDone }: { item: Item; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(item.name);
  const [amount, setAmount] = useState(moneyInput(item.amountMinor));
  const amountMinor = parseMoney(amount);
  const save = useMutation({
    mutationFn: (body: Schemas['UpdateFeeItem']) =>
      call(() => api.PATCH('/api/v1/fee-items/{item_id}', { params: { path: { item_id: item.id } }, body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fee-items'] });
      onDone();
    },
  });
  const changes: Schemas['UpdateFeeItem'] = {};
  if (name.trim() !== item.name) changes.name = name.trim();
  if (amountMinor !== null && amountMinor !== item.amountMinor) changes.amountMinor = amountMinor;

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate(changes);
      }}
    >
      <TextInput label="Name on the bill" required value={name} onChange={(e) => setName(e.target.value)} />
      <TextInput
        label="Amount (GH₵)"
        required
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        error={amountMinor === null ? 'Give an amount like 1500 or 1,500.00' : undefined}
        hint="Fixed once a bill carrying it is issued."
      />
      <ErrorNotice error={save.error} />
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant={item.isActive ? 'dangerGhost' : 'secondary'}
          busy={save.isPending && save.variables?.isActive !== undefined}
          onClick={() => save.mutate({ isActive: !item.isActive })}
        >
          {item.isActive ? 'Switch it off' : 'Switch it back on'}
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onDone}>
            Cancel
          </Button>
          <Button
            type="submit"
            busy={save.isPending && save.variables?.isActive === undefined}
            disabled={Object.keys(changes).length === 0 || amountMinor === null}
          >
            Save
          </Button>
        </div>
      </div>
    </form>
  );
}
