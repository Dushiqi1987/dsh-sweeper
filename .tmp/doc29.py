import io
p = r'D:\harness清理\dsh-sweeper\docs\verification.md'
s = io.open(p, encoding='utf-8').read()
sign = 'demote to the lowest one'
add = """
### 磁盘：已经不存在的文件点删除后不再留在列表里

两个窗口同时开着磁盘页时，A 把文件移进回收站，B 的那一行还在：点删除，宿主拒绝得没错（“the file is gone”），但行留在原地，点几次都一样；系统临时清理器移走文件也一样。之前的「报告页删除同步」只覆盖本进程内的删除，覆盖不到这两种情况。

- 新增 `dropRowsByKeys(rows, keys)`（`lib/disk.js`），按 key 丢掉已经被证明不存在的行；`test/disk.mjs` 两条（只丢命中项、空列表不动），实现前导入即红。
- `/disk/delete` 收集 `vanished`（lstat 失败的那些），把行丢掉、重算 `review.reviewed`、落盘；响应新增 `gone: [...]`，提前返回（全被拒）和正常返回都带。
- 页面把 `gone` 并进要移除的集合，并把提示从「N 个没移动」改成「N 个文件已经不在磁盘上了，已从列表里移除」——安全拒绝和文件本来就不在了，是两件事。
- 回放：`DISK_STATE=vanished` 新 fixture（`refused` + `gone` 同 key），三条断言（文案点名“已经不在了”、行不必重扫就消失、档位计数跟随宿主重算）；全量 101 条 PASS。
- 反向验证：主机端去掉 `if (vanished.length)` 的过滤 → 「and its row leaves the list without a rescan」红；客户端去掉 `res.gone` 循环 → 同一条红。
"""
s = s.rstrip('\n') + '\n' + add
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('docs appended')
