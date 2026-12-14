import io
p = r'D:\harness清理\dsh-sweeper\test\browser\check.mjs'
s = io.open(p, encoding='utf-8').read()
s = s.replace("""        let goneServer = null
        try {""", """        let goneServer = null
        let gonePage = null
        try {""")
s = s.replace("""          const gonePage = await openPage(`http://127.0.0.1:${PORT + 11}/?mode=disk&stop=6000`)""", """          gonePage = await openPage(`http://127.0.0.1:${PORT + 11}/?mode=disk&stop=6000`)""")
s = s.replace("""        } finally {
          if (goneServer) goneServer.kill()
        }""", """        } finally {
          if (gonePage) await gonePage.close()
          if (goneServer) goneServer.kill()
        }""")
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('patched close')
