import json
import sys
from datetime import datetime
from pathlib import Path

from db.config import Settings
from db.connection import read_snapshot, write_transaction
from db.migrate import migrate
from domain.auth import hash_password
from domain.expiry import revise_policy, verify_policy
from domain.stock import PostCommand, StockError, StockScope, post


runtime = Path(__file__).resolve().parents[1] / '.tmp/stock'
database = Settings(environment='rehearsal', database_root=runtime / 'db').database_path
operation = sys.argv[1]
payload = json.load(sys.stdin)


def insert(connection, table, row):
    columns = ', '.join(row)
    placeholders = ', '.join('?' for _ in row)
    connection.execute(f'INSERT INTO {table} ({columns}) VALUES ({placeholders})', tuple(row.values()))


if operation == 'reset':
    for suffix in ('-shm', '-wal', ''):
        Path(f'{database}{suffix}').unlink(missing_ok=True)
    migrate(database)
    with write_transaction(database) as connection:
        for user in payload['users']:
            password = user.pop('password')
            insert(connection, 'user_account', dict(user, password_hash=hash_password(password)))
        for category in payload['categories']:
            insert(connection, 'category', dict(category, name_key=category['name'].casefold()))
        for supplier in payload['suppliers']:
            insert(connection, 'supplier', dict({'address': ''}, **supplier))
        for product in payload['products']:
            insert(connection, 'product', dict({'description': ''}, **product,
                                               name_key=product['name'].casefold(), sku_key=product['sku'].casefold()))
elif operation == 'policy':
    policy = revise_policy(database, payload['owner_id'], payload['zone'], payload['cutoff'])
    assert policy.revision == payload['revision'], policy
    if payload['verified']:
        verify_policy(database, payload['verified_by'], policy.revision,
                      clock=lambda: datetime.fromisoformat(payload['verified_at']))
elif operation == 'snapshot':
    with read_snapshot(database) as connection:
        print(json.dumps({
            table: [dict(row) for row in connection.execute(f'SELECT * FROM {table} ORDER BY rowid')]
            for table in ('stock_scope', 'stock_movement', 'stock_layer', 'stock_allocation',
                          'stock_count', 'stock_request', 'stock_product_history_lock')
        }))
elif operation == 'opening':
    payload['scope'] = StockScope(**payload['scope'])
    try:
        result = post(database, PostCommand(**payload),
                      clock=lambda: datetime.fromisoformat((runtime / 'stock-clock').read_text()))
        print(json.dumps(result))
    except StockError as error:
        print(json.dumps({'code': error.code, 'message': str(error), 'details': error.details}))
elif operation == 'fault':
    with write_transaction(database) as connection:
        if payload['stage'] == 'after_second_layer_update':
            source = int(payload['source_sequence'])
            connection.execute(f'''CREATE TRIGGER e2e_stock_fault AFTER UPDATE ON stock_layer
                WHEN OLD.source_sequence = {source}
                BEGIN SELECT RAISE(ABORT, 'injected second layer failure'); END''')
        elif payload['stage'] == 'after_adjustment_before_count_update':
            count = int(payload['count_id'])
            connection.execute(f'''CREATE TRIGGER e2e_stock_fault BEFORE UPDATE ON stock_count
                WHEN OLD.id = {count} AND EXISTS (SELECT 1 FROM stock_movement WHERE count_id = OLD.id)
                BEGIN SELECT RAISE(ABORT, 'injected count decision failure'); END''')
        else:
            raise ValueError(payload)
elif operation == 'clear-fault':
    with write_transaction(database) as connection:
        connection.execute('DROP TRIGGER IF EXISTS e2e_stock_fault')
else:
    raise ValueError(operation)
