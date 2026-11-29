import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DateTimePicker,
  TimePicker,
  todayIsoDate,
} from '../components/DateTimePicker';

describe('DateTimePicker & TimePicker', () => {
  it('defaults Start at date to today so picking only a time produces today datetime', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Harness() {
      const [val, setVal] = useState('');
      return (
        <DateTimePicker
          label="Start at"
          value={val}
          onChange={(next) => {
            setVal(next);
            onChange(next);
          }}
        />
      );
    }
    render(<Harness />);

    const today = todayIsoDate();
    const dateBtn = screen.getByRole('button', { name: 'Choose start date' });
    expect(dateBtn).toBeInTheDocument();

    // Pick only time without touching date: uses today's date automatically.
    await user.click(screen.getByRole('button', { name: 'Choose start time' }));
    const clock = screen.getByRole('dialog', { name: 'Start time clock' });
    const hourBox = within(clock).getByRole('listbox', { name: 'Hour' });
    const minuteBox = within(clock).getByRole('listbox', { name: 'Minute' });
    await user.click(within(clock).getByRole('button', { name: 'PM' }));
    await user.click(within(hourBox).getByRole('option', { name: '10' }));
    await user.click(within(minuteBox).getByRole('option', { name: '35' }));
    await user.click(within(clock).getByRole('button', { name: 'Done' }));

    expect(onChange).toHaveBeenLastCalledWith(`${today}T22:35`);
    expect(screen.getByLabelText('Start at')).toHaveValue(`${today}T22:35`);
  });

  it('opens a compact calendar popover and updates the date', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Harness() {
      const [val, setVal] = useState(`${todayIsoDate()}T09:00`);
      return (
        <DateTimePicker
          label="Start at"
          value={val}
          onChange={(next) => {
            setVal(next);
            onChange(next);
          }}
        />
      );
    }
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Choose start date' }));
    const cal = screen.getByRole('dialog', { name: 'Choose date calendar' });
    await user.click(within(cal).getByRole('button', { name: 'Next month' }));
    await user.click(within(cal).getByRole('button', { name: '15' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const emitted = onChange.mock.calls[0][0] as string;
    expect(emitted).toMatch(/^\d{4}-\d{2}-15T09:00$/);
  });

  it('allows TimePicker to switch between AM and PM and pick exact minutes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Harness() {
      const [val, setVal] = useState('09:00');
      return (
        <TimePicker
          label="Start time"
          value={val}
          onChange={(next) => {
            setVal(next);
            onChange(next);
          }}
        />
      );
    }
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Choose start time' }));
    const clock = screen.getByRole('dialog', { name: 'Start time clock' });
    const hourBox = within(clock).getByRole('listbox', { name: 'Hour' });
    const minuteBox = within(clock).getByRole('listbox', { name: 'Minute' });
    await user.click(within(clock).getByRole('button', { name: 'PM' }));
    await user.click(within(hourBox).getByRole('option', { name: '03' }));
    await user.click(within(minuteBox).getByRole('option', { name: '42' }));
    await user.click(within(clock).getByRole('button', { name: 'Done' }));

    expect(onChange).toHaveBeenLastCalledWith('15:42');
    expect(screen.getByLabelText('Start time')).toHaveValue('15:42');
  });
});
