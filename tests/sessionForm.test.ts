import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getObservationError,
  getSessionEditEligibilityChecks,
  getSessionEditRequirementChecks,
  getSessionFormError,
  buildSessionUpdates,
  sessionToFormState,
} from '../src/lib/sessionForm';
import type { Session } from '../src/types/database';

const members = [
  { name: 'João', grau: 'Quadro de Mestre', is_socio_nucleo: true },
  { name: 'Maria', grau: 'Quadro de Mestre', is_socio_nucleo: true },
  { name: 'Pedro', grau: 'Quadro de Mestre', is_socio_nucleo: true },
  { name: 'Ana', grau: 'Quadro de Mestre', is_socio_nucleo: true },
];

const participants = { mestres: 1, conselheiros: 0, instrutivo: 0, socios: 0, visitantes: 0, jovens: 0 };

const legacySession: Session = {
  id: 's1',
  date: '2020-01-10T00:00:00+00:00',
  type: 'Primeira Escala',
  dirigente: 'João',
  explanador: null,
  leitor: null,
  mestre_assistente: null,
  registered_by_name: null,
  observation: 'Antiga',
  participants: { ...participants, mestres: 0 },
  total_participants: 0,
  consumption: { total_consumed: 1, is_united: false, sources: [] },
  has_photo: false,
  has_audio: false,
  created_at: '',
  updated_at: '',
};

const editError = (session: Session, change: (state: ReturnType<typeof sessionToFormState>) => void) => {
  const state = sessionToFormState(session);
  change(state);
  const editChecks = getSessionEditRequirementChecks(state.basicData, state.contentData, state.participants, session);
  return getSessionFormError(state.basicData, state.participants, {
    members,
    requireRegisteredBy: false,
    eligibilityChecks: getSessionEditEligibilityChecks(state.basicData, session),
    editChecks,
  }, state.contentData);
};

test('edição de sessão legada só na observação não exige campos históricos', () => {
  const session = { ...legacySession, mestre_assistente: 'M. Maria' };
  assert.equal(editError(session, (state) => { state.contentData.observation = 'Corrigida'; }), null);
});

test('mestre assistente histórico inalterado não bloqueia a edição; trocá-lo exige mestre sócio', () => {
  const observationOnly = (state: ReturnType<typeof sessionToFormState>) => { state.contentData.observation = 'Corrigida'; };
  assert.equal(editError(legacySession, observationOnly), null);
  const notSocio = { ...legacySession, mestre_assistente: 'Fora' };
  assert.equal(editError(notSocio, observationOnly), null);
  assert.match(editError(legacySession, (state) => { state.basicData.mestre_assistente = 'Fora'; }) ?? '', /sócio do núcleo/);
});

test('alterar o tipo revalida mestre assistente, explanador e leitor', () => {
  assert.equal(
    editError(legacySession, (state) => { state.basicData.type = 'Segunda Escala'; }),
    'Preencha os campos obrigatórios',
  );
});

test('alterar explanador exige leitor no tipo que o requer', () => {
  const session = { ...legacySession, mestre_assistente: 'M. Maria' };
  assert.equal(
    editError(session, (state) => { state.basicData.explanador = 'Pedro'; }),
    'Explanador e Leitor são obrigatórios para este tipo de sessão',
  );
});

test('alterar participantes revalida participantes', () => {
  // Participantes legados inválidos (total 0) não bloqueiam se não mudaram.
  const session = { ...legacySession, mestre_assistente: 'M. Maria' };
  assert.equal(editError(session, (state) => { state.participants = { ...state.participants }; }), null);
  const changed = editError(session, (state) => { state.participants = { ...participants, mestres: 0, socios: -1 }; });
  assert.match(changed ?? '', /participante/);
});

test('alterar mestre assistente para vazio é rejeitado', () => {
  const session = { ...legacySession, mestre_assistente: 'M. Maria', explanador: 'Pedro', leitor: 'Ana', participants, total_participants: 1 };
  assert.equal(
    editError(session, (state) => { state.basicData.mestre_assistente = ''; }),
    'Preencha os campos obrigatórios',
  );
});

test('cadastro continua exigindo todos os campos', () => {
  const state = sessionToFormState(legacySession);
  assert.equal(
    getSessionFormError(state.basicData, participants, { members, requireRegisteredBy: false }, state.contentData),
    'Preencha os campos obrigatórios',
  );
});

test('observação não pode imitar o prefixo de transmissão', () => {
  const basic = sessionToFormState(legacySession).basicData;
  const message = getObservationError(basic, { has_photo: false, has_audio: false, observation: '  [Transmissão da Assistência - 2º Dirigente: X] oi' });
  assert.match(message ?? '', /Transmissão da Assistência/);
  assert.equal(getObservationError(basic, { has_photo: false, has_audio: false, observation: 'Sobre a [Transmissão da Assistência' }), null);
  assert.equal(
    getObservationError({ ...basic, type: 'Extra', is_transmissao_assistencia: true, segundo_dirigente: 'Maria' },
      { has_photo: false, has_audio: false, observation: '[Transmissão da Assistência' }),
    null,
  );
});

test('getSessionFormError rejeita prefixo de transmissão na observação', () => {
  const session = { ...legacySession, mestre_assistente: 'M. Maria', explanador: 'Pedro', leitor: 'Ana', participants, total_participants: 1 };
  assert.match(
    editError(session, (state) => { state.contentData.observation = '[Transmissão da Assistência'; }) ?? '',
    /Transmissão da Assistência/,
  );
});

test('prefixo de transmissão em tipo sem transmissão é mantido na observação ao editar', () => {
  const observation = '[Transmissão da Assistência - 2º Dirigente: Maria]\nTexto antigo';
  const session = { ...legacySession, type: 'Quadro de Mestres', mestre_assistente: 'M. Maria', observation };
  const state = sessionToFormState(session);
  assert.equal(state.basicData.is_transmissao_assistencia, false);
  assert.equal(state.contentData.observation, observation);

  // Editar outro campo não força alterar a observação legada nem a apaga.
  const change = (current: ReturnType<typeof sessionToFormState>) => { current.contentData.has_photo = true; };
  assert.equal(editError(session, change), null);
  const edited = sessionToFormState(session);
  change(edited);
  const updates = buildSessionUpdates(edited.basicData, edited.contentData, edited.participants, session);
  assert.equal(updates.observation, observation);
});

test('sessão com transmissão continua separando o prefixo da observação', () => {
  const observation = '[Transmissão da Assistência - 2º Dirigente: Maria]\nTexto';
  const state = sessionToFormState({ ...legacySession, observation });
  assert.equal(state.basicData.is_transmissao_assistencia, true);
  assert.equal(state.basicData.segundo_dirigente, 'Maria');
  assert.equal(state.contentData.observation, 'Texto');
});
