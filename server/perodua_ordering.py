"""Ordering and trip summaries shared by first exports and reopened dates."""
from perodua_rules import pido_family, pido_key, item_number


def delivery_trip(data):
    value = data.get('delivery_trip')
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def trip_key(data):
    return delivery_trip(data) if delivery_trip(data) is not None else float('inf')


def ordered_items(documents):
    """PG sorts by trip, PM by PIDO, and PK by date and trip."""
    pg, pm, remaining = [], [], []
    for entry in documents:
        family = pido_family(entry['data']['PIDO'])
        if family == 'PG':
            pg.append(entry)
        elif family == 'PM':
            pm.append(entry)
        else:
            remaining.append(entry)
    pg.sort(key=lambda entry: (trip_key(entry['data']), entry['data']['delivery_date'],
                               pido_key(entry['data']['PIDO']), entry['key']))
    pm.sort(key=lambda entry: (pido_key(entry['data']['PIDO']), entry['data']['delivery_date'],
                               trip_key(entry['data']), entry['key']))
    remaining.sort(key=lambda entry: (entry['data']['delivery_date'], trip_key(entry['data']),
                                      entry['data'].get('delivery_time', ''), pido_key(entry['data']['PIDO']), entry['key']))
    result = []
    for entry in pg + pm + remaining:
        result.extend((entry, item) for item in sorted(entry['data'].get('Item', []), key=item_number))
    return result


def order_documents(documents):
    # Documents with no items are retained for metadata/legacy unit callers.
    expanded = [dict(entry, data={**entry['data'], 'Item': entry['data'].get('Item') or [{}]}) for entry in documents]
    by_key = {entry['key']: entry for entry in documents}
    result, seen = [], set()
    for entry, _ in ordered_items(expanded):
        if entry['key'] not in seen:
            result.append(by_key[entry['key']])
            seen.add(entry['key'])
    return result


def trip_summary(documents):
    trips = {(entry['data']['delivery_date'], delivery_trip(entry['data']))
             for entry in documents if delivery_trip(entry['data']) is not None}
    return {'trip_count': len(trips),
            'missing_trip_count': sum(delivery_trip(entry['data']) is None for entry in documents),
            'trips': [{'delivery_date': date, 'trip': trip} for date, trip in sorted(trips)]}
