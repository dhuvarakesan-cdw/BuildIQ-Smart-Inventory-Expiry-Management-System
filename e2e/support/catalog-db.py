import json
import sys
from pathlib import Path

from db.config import Settings
from db.connection import read_snapshot, write_transaction
from domain.auth import hash_password


operation = sys.argv[1]
payload = json.load(sys.stdin)
e2e = Path(__file__).resolve().parents[1]
database = Settings(environment='rehearsal', database_root=e2e / '.tmp/catalog/db').database_path


def insert(connection, table, row):
    columns = ', '.join(row)
    parameters = ', '.join('?' for _ in row)
    connection.execute(f'INSERT INTO {table} ({columns}) VALUES ({parameters})', tuple(row.values()))


if operation == 'snapshot':
    with read_snapshot(database) as connection:
        print(json.dumps({
            table: [dict(row) for row in connection.execute(f'SELECT * FROM {table} ORDER BY rowid')]
            for table in ('category', 'supplier', 'product', 'backup_designation', 'product_history_lock')
        }))
elif operation == 'transfer':
    with write_transaction(database) as connection:
        for account in payload:
            connection.execute('UPDATE user_account SET role = ? WHERE id = ?',
                               (account['role'], account['user_id']))
elif operation == 'reset':
    with write_transaction(database) as connection:
        connection.execute('UPDATE backup_designation SET user_id = NULL')
        for table in ('identity_audit', 'identity_session', 'user_account', 'product_history_lock',
                      'product', 'supplier', 'category'):
            connection.execute(f'DELETE FROM {table}')
        for user in payload['users']:
            password = user.pop('password')
            insert(connection, 'user_account', dict(user, password_hash=hash_password(password)))
        for category in payload['categories']:
            insert(connection, 'category', dict(category, name_key=category['name'].casefold()))
        for supplier in payload['suppliers']:
            insert(connection, 'supplier', supplier)
        for product in payload['products']:
            insert(connection, 'product', dict(product, name_key=product['name'].casefold(),
                                               sku_key=product['sku'].casefold()))
        if payload.get('backup') is not None:
            connection.execute('UPDATE backup_designation SET user_id = ?', (payload['backup'],))
        for product_id in payload['historyLocks']:
            insert(connection, 'product_history_lock', {'product_id': product_id})
else:
    raise ValueError(operation)
