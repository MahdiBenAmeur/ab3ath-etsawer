#!/bin/bash
# Makes a throwaway certificate authority and a certificate for localhost, so Safari treats the test server as secure.
set -e
D=${1:-/tmp/lab-certs}; mkdir -p "$D"; cd "$D"
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -sha256 -subj "/CN=ab3ath device lab CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout key.pem -out leaf.csr 2>/dev/null
printf "subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\n" > ext.cnf
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 300 -sha256 -extfile ext.cnf -out leaf.pem 2>/dev/null
cat leaf.pem ca.pem > cert.pem
echo "certificates in $D"
