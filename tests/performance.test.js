const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { EventEmitter } = require('node:events');
const User = require('../src/models/User');
const Barber = require('../src/models/Barber');
const Service = require('../src/models/Service');
const Appointment = require('../src/models/Appointment');
const { hydrateBarberServices } = require('../src/utils/barberServices');
const { requestPerformance, monitorMongo } = require('../src/middleware/performance');
const appointments = require('../src/routes/appointments');
const { buildZonedDayRange } = require('../src/utils/timeZone');
const ids = { user:'507f1f77bcf86cd799439011', barber:'507f1f77bcf86cd799439012', service:'507f1f77bcf86cd799439013' };

async function serve(t, router, user) {
  const app = express();
  app.use(requestPerformance);
  app.use('/api/appointments', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();}));
  const token = jwt.sign(user, 'performance-test-secret');
  return async (query, authenticated = true) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/appointments${query}`, {
      headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
    });
    return {status:res.status, body:await res.json(), timing:res.headers.get('Server-Timing')};
  };
}

test('bounded appointment queries preserve authorization, projection, ordering, and timezone', async t => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'performance-test-secret';
  t.after(() => { if(previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  t.mock.method(User, 'findById', () => ({lean: async () => ({_id:ids.user, isMainAdmin:true})}));
  let filter, projection, sort;
  t.mock.method(Appointment, 'find', q => {filter=q; return {
    select(p){projection=p;return this;}, sort(s){sort=s;return this;},
    populate(){return this;}, lean:async()=>[],
  };});
  const get = await serve(t, appointments, {_id:ids.user, role:'admin'});
  const result = await get('?from=2026-10-24&to=2026-10-25');
  assert.equal(result.status,200);
  assert.deepEqual(filter.startAt, {$gte:buildZonedDayRange('2026-10-24').dayStart, $lte:buildZonedDayRange('2026-10-25').dayEnd});
  assert.deepEqual(sort,{startAt:1});
  assert.ok(projection.includes('customerName'));
  assert.ok(!projection.includes('createdByUserId'));
  assert.match(result.timing,/app;dur=/);
  for (const query of ['?from=2026-02-30&to=2026-03-01','?from=2026-01-01','?from=2026-01-01&to=2026-12-31','?from=2026-10-25&to=2026-10-24']) {
    assert.equal((await get(query)).status,400);
  }
  // A regular user's request remains scoped even when they supply another barber.
  const customerGet=await serve(t,appointments,{_id:ids.user,role:'user'});
  await customerGet(`?from=2026-10-24&to=2026-10-24&barberId=${ids.barber}`);
  assert.equal(filter.createdByUserId,ids.user);
  // A barber admin's own barber overrides any requested barber.
  t.mock.method(User, 'findById', () => ({lean:async()=>({_id:ids.user,isMainAdmin:false,barberId:ids.barber})}));
  t.mock.method(Barber,'findById',()=>({select(){return this;},lean:async()=>({_id:ids.barber,name:'another barber'})}));
  const barberGet=await serve(t,appointments,{_id:ids.user,role:'admin',barberId:ids.barber});
  await barberGet('?from=2026-10-24&to=2026-10-24&barberId=507f1f77bcf86cd799439099');
  assert.equal(String(filter.barberId),ids.barber);
  assert.equal((await get("", false)).status,401);
});

test('shared service catalog eliminates per-barber service queries with identical output', async t => {
  const service={_id:ids.service,name:'Haircut',price:50,durationMin:30};
  let reads=0;
  t.mock.method(Service,'find',()=>{reads++;return {lean:async()=>[service]};});
  const assignments=[{serviceId:ids.service,price:60,durationMin:25}];
  const before=await Promise.all(Array.from({length:5},()=>hydrateBarberServices(assignments)));
  assert.equal(reads,5);
  reads=0;
  const catalog=await Service.find({}).lean();
  const map=new Map(catalog.map(s=>[String(s._id),s]));
  const after=await Promise.all(Array.from({length:5},()=>hydrateBarberServices(assignments,map)));
  assert.equal(reads,1);
  assert.deepEqual(after,before);
  console.info('CONTROLLED QUERY COUNT: five barbers, catalog reads 5 -> 1 (stubbed database; no latency claim)');
});

test('performance monitoring counts parallel database commands and emits no request contents', async t => {
  const client=new EventEmitter(); monitorMongo(client); monitorMongo(client);
  const req={path:'/api/appointments/private-id',method:'GET',route:{path:'/:id'}};
  const res=new EventEmitter(); res.statusCode=200;res.writableFinished=true;
  const headers={};res.setHeader=(k,v)=>{headers[k]=v;};res.writeHead=()=>{};
  const logs=[];t.mock.method(console,'info',value=>logs.push(JSON.parse(value)));
  const prior=process.env.PERF_LOG_ALL; process.env.PERF_LOG_ALL='true';
  t.after(()=>{if(prior===undefined)delete process.env.PERF_LOG_ALL;else process.env.PERF_LOG_ALL=prior;});
  requestPerformance(req,res,()=>{
    client.emit('commandStarted',{requestId:1,command:{secret:'never log this'}});
    client.emit('commandStarted',{requestId:2});
    client.emit('commandSucceeded',{requestId:1});
    client.emit('commandFailed',{requestId:2,failure:new Error('private detail')});
    res.writeHead(200);res.emit('finish');res.emit('close');
  });
  assert.equal(logs.length,1);assert.equal(logs[0].dbOperations,2);assert.equal(logs[0].dbErrors,1);
  assert.equal(logs[0].route,'/api/appointments:/:id');
  assert.ok(!JSON.stringify(logs).includes('private'));assert.match(headers['Server-Timing'],/dbops;desc="2"/);
});

test('/me reuses its authoritative user read and returns no password', async t => {
  const authRoutes=require('../src/routes/auth.routes');
  const handler=authRoutes.stack.find(layer=>layer.route?.path==='/me').route.stack.at(-1).handle;
  const prior=process.env.JWT_SECRET;process.env.JWT_SECRET='performance-test-secret';
  t.after(()=>{if(prior===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=prior;});
  let userReads=0,barberReads=0;
  t.mock.method(User,'findById',()=>{userReads++;return {lean:async()=>({_id:ids.user,role:'admin',barberId:ids.barber,isMainAdmin:true,password:'never-return'})};});
  t.mock.method(Barber,'findById',()=>{barberReads++;return {select(){return this;},lean:async()=>({_id:ids.barber})};});
  const token=jwt.sign({_id:ids.user},'performance-test-secret');
  let result;
  await handler({headers:{authorization:`Bearer ${token}`}},{json:value=>{result=value;}});
  assert.equal(userReads,1);assert.equal(barberReads,1);
  assert.equal(result.user.isMainAdmin,true);assert.equal(result.user.password,undefined);
});
