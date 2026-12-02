from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
from perodua_business_date import delivery_business_date
from perodua_cli import generate_saved
from perodua_storage import load_ledger, save_ledger
from excel_export import document_key
from functions_Perodua import collect_delivery_datetime
from openpyxl import load_workbook


def document(pido, day, time, trip=1):
    pg = pido.startswith('PG')
    data = {'PIDO': pido, 'delivery_date': day, 'delivery_time': time, 'delivery_trip': trip,
            'Item': [{'number': 1, 'back_no': 'GCI010' if pg else 'GC501',
                      'part_no': '58510-BZN90-C0' if pg else '64770-BZU90-C0',
                      'part_name': 'CARPET', 'qty_per_box': 30, 'total_box': 2, 'total_qty': 60}]}
    return {'key': document_key(data), 'source_file': pido + '.pdf', 'data': data, 'rows': None}


class PeroduaCutoffTest(unittest.TestCase):
    def test_pdf_time_boundary_and_calendar_rollovers(self):
        for day, clock, expected in [('2026-11-24', '00:00', '2026-11-23'),
                                     ('2026-11-24', '07:59', '2026-11-23'),
                                     ('2026-11-24', '08:00', '2026-11-24'),
                                     ('2026-11-24', '23:59', '2026-11-24'),
                                     ('2026-12-01', '07:30', '2026-11-30'),
                                     ('2027-01-01', '07:30', '2026-12-31'),
                                     ('2028-03-01', '07:30', '2028-02-29')]:
            with self.subTest(day=day, clock=clock):
                self.assertEqual(delivery_business_date({'delivery_date': day, 'delivery_time': clock}), expected)
        with self.assertRaisesRegex(ValueError, 'delivery date/time'):
            delivery_business_date({'delivery_date': '2026-11-24'})

    def test_pg_combines_dates_by_trip_while_pm_pk_keep_cutoff(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            entries = [document('PG8', '2026-11-23', '12:00', 8), document('PG6', '2026-11-24', '04:10', 6),
                       document('PG4', '2026-11-24', '12:20', 4), document('PG5', '2026-11-24', '02:25', 5),
                       document('PM1', '2026-11-23', '12:00'),
                       document('001', '2026-11-24', '07:59'), document('PM2', '2026-11-24', '08:00'),
                       document('002', '2026-11-24', '10:00')]
            save_ledger(root, {'documents': entries, 'last_used': None, 'models': {}})
            saved = generate_saved(root, root / 'unused.json', [entry['key'] for entry in entries],
                                   date_action='save', batch_id='test', now=datetime(2035, 1, 1, tzinfo=timezone.utc))
            self.assertEqual(saved['status'], 'ready')
            counts = {(entry['date'], entry['family']): entry['order_count'] for entry in saved['dates']}
            self.assertEqual(counts, {('2026-11-23', 'PG'): 4, ('2026-11-23', 'PM_PK'): 2,
                                      ('2026-11-24', 'PM_PK'): 2})
            for output in saved['outputs']:
                stamp = output['date']['date'].split('-')
                self.assertTrue(output['filename'].startswith(f'{stamp[2]}-{stamp[1]}-{stamp[0]}_PERODUA_'))
                self.assertEqual(output['generated_date'], '2035-01-01')
            mixed = next(output for output in saved['outputs'] if output['date']['date'] == '2026-11-23' and output['date']['family'] == 'PM_PK')
            book = load_workbook(mixed['path'])
            try:
                self.assertEqual(book.active['H2'].value.date().isoformat(), '2026-11-23')
                self.assertEqual(book.active['H3'].value.date().isoformat(), '2026-11-24')
                self.assertEqual(book.active['L3'].value.strftime('%H:%M'), '07:59')
            finally:
                book.close()
            pg = next(output for output in saved['outputs'] if output['date']['family'] == 'PG')
            book = load_workbook(pg['path'])
            try:
                self.assertEqual([cell.value for cell in book.active['J'][1:]], [4, 5, 6, 8])
                self.assertEqual(book.active['F2'].value.date().isoformat(), '2026-11-24')
                self.assertEqual(book.active['F5'].value.date().isoformat(), '2026-11-23')
            finally:
                book.close()
            self.assertEqual({(entry['family'], entry['date_basis']) for entry in load_ledger(root)['dates']},
                             {('PG', 'earliest_delivery_date'), ('PM_PK', 'delivery_cutoff_08')})

    def test_append_pg_accepts_different_dates_for_new_and_existing_batches(self):
        for date_basis in ('earliest_delivery_date', 'printed_delivery_date', 'delivery_cutoff_08'):
            with self.subTest(date_basis=date_basis), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                first = document('PG4', '2026-11-24', '12:20', 4)
                same_day = document('PG5', '2026-11-24', '02:25', 5)
                other_day = document('PG3', '2026-11-25', '04:10', 3)
                save_ledger(root, {'documents': [first, same_day, other_day]})
                saved = generate_saved(root, root / 'unused.json', [first['key']], date_action='save', save_date='2026-11-24')
                identity = saved['date']['id']
                ledger = load_ledger(root)
                ledger['dates'][0]['date_basis'] = date_basis
                save_ledger(root, ledger)
                appended = generate_saved(root, root / 'unused.json', [same_day['key']], date_action='save', save_id=identity)
                self.assertEqual(appended['date']['order_numbers'], ['PG4', 'PG5'])
                merged = generate_saved(root, root / 'unused.json', [other_day['key']], date_action='save', save_id=identity)
                self.assertEqual(merged['date']['order_numbers'], ['PG3', 'PG4', 'PG5'])
                self.assertEqual(len(load_ledger(root)['dates']), 1)

    def test_pg_retry_reuses_the_batch_when_an_earlier_date_is_added(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            later = document('PG2', '2026-11-25', '', 2)
            earlier = document('PG5', '2026-11-24', '', 5)
            save_ledger(root, {'documents': [later, earlier]})
            saved = generate_saved(root, root / 'unused.json', [later['key']], date_action='save', batch_id='retry')
            retried = generate_saved(root, root / 'unused.json', [earlier['key']], date_action='save', batch_id='retry')
            self.assertEqual(retried['date']['id'], saved['date']['id'])
            self.assertEqual(retried['date']['date'], '2026-11-24')
            self.assertEqual(retried['date']['order_numbers'], ['PG2', 'PG5'])
            self.assertEqual(len(load_ledger(root)['dates']), 1)

    def test_pg_resolves_older_document_keys_after_clock_or_trip_metadata_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            numbered = document('PG4', '2026-11-24', '02:25', 4)
            unnumbered = document('PG5', '2026-11-24', '04:10', None)
            numbered['key'] = 'older-numbered-key'
            unnumbered['key'] = 'older-unnumbered-key'
            save_ledger(root, {'documents': [numbered, unnumbered]})
            revised_numbered = root / 'revised-pg4.json'
            revised_numbered.write_text(json.dumps({**numbered['data'], 'delivery_time': '14:25'}), encoding='utf-8')
            revised_unnumbered = root / 'revised-pg5.json'
            revised_unnumbered.write_text(json.dumps({**unnumbered['data'], 'delivery_time': '', 'delivery_trip': 5}), encoding='utf-8')
            saved = generate_saved(root, root / 'unused.json', document_jsons=[revised_numbered, revised_unnumbered], date_action='save')
            self.assertEqual(saved['document_keys'], ['older-numbered-key', 'older-unnumbered-key'])

    def test_pg_uses_the_date_even_with_inconsistent_clocks(self):
        schedule = 'Delivery Date/Time: 24/11/2026 02:25 P\nDelivery Date/Time: 24/11/2026 14:25'
        self.assertEqual(collect_delivery_datetime(schedule, require_time=False),
                         {'delivery_date': '2026-11-24', 'delivery_time': ''})
        with self.assertRaisesRegex(ValueError, 'different delivery dates/times'):
            collect_delivery_datetime(schedule)
        with self.assertRaisesRegex(ValueError, 'different delivery dates/times'):
            collect_delivery_datetime(schedule + '\nDelivery Date/Time: 25/11/2026', require_time=False)

    def test_append_respects_cutoff_entry_and_preserves_its_date_on_completion(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            first, before, after = document('PM1', '2026-11-23', '12:00'), document('001', '2026-11-24', '07:59'), document('002', '2026-11-24', '08:00')
            save_ledger(root, {'documents': [first, before, after], 'last_used': None, 'models': {}})
            saved = generate_saved(root, root / 'unused.json', [first['key']], date_action='save')
            identity = saved['date']['id']
            appended = generate_saved(root, root / 'unused.json', [before['key']], date_action='save', save_id=identity)
            self.assertEqual(appended['date']['family'], 'PM_PK')
            self.assertEqual(appended['date']['date'], '2026-11-23')
            before_reject = load_ledger(root)
            with self.assertRaisesRegex(ValueError, 'another date'):
                generate_saved(root, root / 'unused.json', [after['key']], date_action='save', save_id=identity)
            self.assertEqual(load_ledger(root), before_reject)
            complete = generate_saved(root, root / 'unused.json', date_action='complete', save_id=identity,
                                      now=datetime(2035, 1, 1, tzinfo=timezone.utc))
            self.assertEqual(complete['date']['date'], '2026-11-23')
            self.assertTrue(complete['filename'].startswith('23-11-2026_PERODUA_PM_PK_PO'))


if __name__ == '__main__':
    unittest.main()
