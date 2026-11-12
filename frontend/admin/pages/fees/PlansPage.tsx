/**
 * Payment plans: ways to split a term's bill into dated parts ("half now,
 * the rest in two monthly parts"). Chosen when the bills are issued, or for
 * one bill afterwards, while nothing has been paid on it.
 *
 * Each part is a share of the bill, due a number of days after the first
 * part. The shares add up to the whole; the last part takes any pesewa that
 * rounding left over.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { useCan } from '../../../src/auth/AuthProvider';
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
import { useLevels } from '../../../src/lib/lookups';
import { parsePercent } from './DiscountsPage';
import { percentText } from '../../../src/pages/fees/shared';

type Plan = Schemas['PlanOut'];

export function usePlans(includeInactive = false) {
  return useQuery({
    queryKey: ['instalment-plans', includeInactive],
    queryFn: () => call(() => api.GET('/api/v1/instalment-plans', { params: { query: { includeInactive } } })),
  });
}

/** "50% first, 30% after 30 days, 20% after 60 days". */
export function partsText(plan: Plan): string {
  return plan.splits
    .map((s, i) =>
      i === 0 && s.dueOffsetDays === 0
        ? `${percentText(s.percentBp)} first`
        : `${percentText(s.percentBp)} after ${s.dueOffsetDays} days`,
    )
    .join(', ');
}

export function PlansPage() {
  const can = useCan();
  const queryClient = useQueryClient();
  const levels = useLevels();
  const [showOff, setShowOff] = useState(false);
  const [adding, setAdding] = useState(false);
  const plans = usePlans(showOff);
  const manage = can('fee_items.manage');
  const toggle = useMutation({
    mutationFn: (plan: Plan) =>
      call(() =>
        api.PATCH('/api/v1/instalment-plans/{plan_id}', {
          params: { path: { plan_id: plan.id } },
          body: { isActive: !plan.isActive },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['instalment-plans'] }),
  });

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Payment plans"
        description="Ways to split a bill into dated parts. Choose one when issuing a term’s bills, or for one bill nothing has been paid on yet."
        actions={manage && <Button onClick={() => setAdding(true)}>New plan</Button>}
      />
      <div className="mb-4">
        <Checkbox label="Show plans that are switched off" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />
      </div>
      {plans.isPending && <Loading />}
      <ErrorNotice error={plans.error ?? toggle.error} onRetry={() => plans.refetch()} />
      {plans.data && plans.data.data.length === 0 && (
        <EmptyState title="No payment plans yet">Without one, each bill is paid in one go by its due date.</EmptyState>
      )}
      {plans.data && plans.data.data.length > 0 && (
        <Card>
          <Table
            head={
              <tr>
                <th className={th}>Plan</th>
                <th className={th}>Parts</th>
                <th className={th}>Level</th>
                {manage && (
                  <th className={th}>
                    <span className="sr-only">Switch</span>
                  </th>
                )}
              </tr>
            }
          >
            {plans.data.data.map((p) => (
              <tr key={p.id} className={p.isActive ? '' : 'text-slate-400'}>
                <td className={td}>
                  <span className="font-medium">{p.name}</span> {!p.isActive && <Badge status="CANCELLED">Off</Badge>}
                </td>
                <td className={`${td} text-xs`}>{partsText(p)}</td>
                <td className={td}>{levels.data?.data.find((l) => l.id === p.levelId)?.name ?? 'Every level'}</td>
                {manage && (
                  <td className={`${td} text-right`}>
                    <Button
                      variant={p.isActive ? 'dangerGhost' : 'ghost'}
                      busy={toggle.isPending && toggle.variables?.id === p.id}
                      onClick={() => toggle.mutate(p)}
                      aria-label={`${p.isActive ? 'Switch off' : 'Switch on'} ${p.name}`}
                    >
                      {p.isActive ? 'Switch off' : 'Switch on'}
                    </Button>
                  </td>
                )}
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Dialog open={adding} title="New payment plan" onClose={() => setAdding(false)} wide>
        {adding && <NewPlan onDone={() => setAdding(false)} />}
      </Dialog>
    </>
  );
}

interface PartRow {
  percent: string;
  days: string;
}

function NewPlan({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const levels = useLevels();
  const [name, setName] = useState('');
  const [levelId, setLevelId] = useState('');
  const [parts, setParts] = useState<PartRow[]>([
    { percent: '50', days: '0' },
    { percent: '50', days: '30' },
  ]);
  const read = parts.map((p) => ({ bp: parsePercent(p.percent), days: /^\d{1,4}$/.test(p.days.trim()) ? Number(p.days) : null }));
  const total = read.reduce((sum, p) => sum + (p.bp ?? 0), 0);
  const forwards = read.every((p, i) => p.days !== null && (i === 0 || p.days > (read[i - 1]!.days ?? Infinity)));
  const valid = read.every((p) => p.bp !== null && p.days !== null) && total === 10000 && forwards;
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/instalment-plans', {
          body: {
            name: name.trim(),
            levelId: levelId || null,
            splits: read.map((p) => ({ percentBp: p.bp!, dueOffsetDays: p.days! })),
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['instalment-plans'] });
      onDone();
    },
  });
  const change = (index: number, key: keyof PartRow, value: string) =>
    setParts((list) => list.map((p, i) => (i === index ? { ...p, [key]: value } : p)));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput label="Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Three parts: 50/30/20" />
        <SelectInput label="Level" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
          <option value="">Every level</option>
          {levels.data?.data.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-700">Parts</legend>
        {parts.map((part, i) => (
          <div key={i} className="flex items-end gap-3">
            <div className="w-32">
              <TextInput
                label={`Part ${i + 1}: share (%)`}
                inputMode="decimal"
                value={part.percent}
                onChange={(e) => change(i, 'percent', e.target.value)}
              />
            </div>
            <div className="w-44">
              <TextInput
                label={`Part ${i + 1}: days after the first`}
                inputMode="numeric"
                value={part.days}
                onChange={(e) => change(i, 'days', e.target.value)}
              />
            </div>
            {parts.length > 1 && (
              <Button
                variant="dangerGhost"
                onClick={() => setParts((list) => list.filter((_, j) => j !== i))}
                aria-label={`Remove part ${i + 1}`}
              >
                Remove
              </Button>
            )}
          </div>
        ))}
        {parts.length < 12 && (
          <Button
            variant="ghost"
            onClick={() =>
              setParts((list) => [...list, { percent: '', days: String((read[read.length - 1]?.days ?? 0) + 30) }])
            }
          >
            Add a part
          </Button>
        )}
        <p className={`text-sm ${total === 10000 ? 'text-slate-600' : 'font-medium text-red-700'}`} role="status">
          The parts come to {percentText(total)}
          {total === 10000 ? '.' : ': they must come to 100%.'}
          {!forwards && ' Each part must be due after the one before.'}
        </p>
      </fieldset>
      <ErrorNotice error={create.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={create.isPending} disabled={name.trim().length < 2 || !valid}>
          Make the plan
        </Button>
      </div>
    </form>
  );
}
