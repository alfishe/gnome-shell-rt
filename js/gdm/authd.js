// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-

import GLib from 'gi://GLib';
import {MessageType} from './util.js';
import {authd as Authd, gdm as AuthdGdm, pam as AuthdPam} from './authdProtocol.min.js';
import {UnifiedAuthService} from './unifiedMechanism.js';
import * as Const from './const.js';

export const SERVICE_NAME = 'gdm-authd';

const STRING_PROTOCOL_NAME = 'com.ubuntu.authd.gdm';
const STRING_PROTOCOL_VERSION_ = 1;

const AuthMechanismIDs = Object.freeze({
    BrokerSelection: 'authd-broker-selection',
    AuthModeSelection: 'authd-auth-mode-selection',
});


// FIXME: Add to proto!
const AuthResult = Object.freeze({
    Granted: 'granted',
    Denied: 'denied',
    Cancelled: 'cancelled',
    Retry: 'retry',
    Next: 'next',
});

// MOVE To proto?!
const UILayoutTypes = Object.freeze({
    Form: 'form',
    NewPassword: 'newpassword',
    QrCode: 'qrcode',
});

const EntryTypes = Object.freeze({
    Chars: 'chars',
    CharsPassword: 'chars_password',
    Digits: 'digits',
    DigitsPassword: 'digits_password',
});

function isEntryPassword(entryType) {
    switch (entryType) {
    case EntryTypes.Chars:
    case EntryTypes.Digits:
        return false;
    default:
        return true;
    }
}

function isEntryPIN(entryType) {
    switch (entryType) {
    case EntryTypes.Digits:
    case EntryTypes.DigitsPassword:
        return true;
    default:
        return false;
    }
}

export class AuthdSwitchableHandler extends UnifiedAuthService {
    get protocolName() {
        return STRING_PROTOCOL_NAME;
    }

    getSupportedRoles() {
        return [
            Const.PASSWORD_ROLE_NAME,
            Const.WEB_LOGIN_ROLE_NAME,
            Const.CHOICE_LIST_ROLE_NAME,
            Const.PLAIN_TEXT_ROLE_NAME,
            Const.MESSAGE_ROLE_NAME,
        ];
    }

    constructor() {
        super();
        this._brokers = {};
        this._authModes = {};
        this._authMechanisms = {};
        this._pendingEvents = [];
        this._stage = undefined;
        this._pendingNewChallenge = null;
    }

    handleProtocolRequest(protocol, version, json) {
        const authdData = AuthdGdm.Data.fromObject(JSON.parse(json));
        const reply = this._handleAuthdProtocol(authdData);

        this.sendProtocolResponse(reply.toJSON());
    }

    getProtocolResponse(_mechanism, _role, _response) {
        throw new Error('This should not be called!');
    }

    _handleAuthdProtocol(authdData) {
        switch (authdData.type) {
        case AuthdGdm.DataType.hello:
            console.log('Starting authd protocol');
            return new AuthdGdm.Data({
                type: AuthdGdm.DataType.hello,
                hello: new AuthdGdm.HelloData({version: 1}),
            });
        case AuthdGdm.DataType.poll: {
            /* gather the events happened meanwhile awaiting... here... */
            const pendingEvents = this._pendingEvents;
            this._pendingEvents = [];
            return new AuthdGdm.Data({
                type: AuthdGdm.DataType.pollResponse,
                pollResponse: pendingEvents,
            });
        }
        case AuthdGdm.DataType.request:
            return new AuthdGdm.Data({
                type: AuthdGdm.DataType.response,
                response: new AuthdGdm.ResponseData({
                    type: authdData.request.type,
                    ...this._handleAuthdRequest(authdData.request),
                }),
            });
        case AuthdGdm.DataType.event:
            this._handleAuthdEvent(authdData.event);
            return new AuthdGdm.Data({
                type: AuthdGdm.DataType.eventAck,
            });
        default:
            throw new Error(`Unhandled type ${authdData.type}`);
        }
    }

    _handleAuthdRequest(request) {
        switch (request.type) {
        case AuthdGdm.RequestType.uiLayoutCapabilities: {
            const supportedEntries = Object.values(EntryTypes).join(',');
            const supportedWait = [true, false].join(',');
            return {
                uiLayoutCapabilities: new AuthdGdm.Responses.UiLayoutCapabilities({
                    supportedUiLayouts: [
                        new Authd.UILayout({
                            type: UILayoutTypes.Form,
                            label: 'required',
                            wait: `optional:${supportedWait}`,
                            entry: `optional:${supportedEntries}`,
                        }),
                        new Authd.UILayout({
                            type: UILayoutTypes.NewPassword,
                            label: 'required',
                            entry: `optional:${supportedEntries}`,
                        }),
                        new Authd.UILayout({
                            type: UILayoutTypes.QrCode,
                            content: 'required',
                            wait: `required:${supportedWait}`,
                            label: 'required',
                            button: 'optional',
                        }),
                    ],
                }),
            };
        }

        case AuthdGdm.RequestType.changeStage: {
            // FIXME: Check is valid value of AuthdPam.Stage
            this._onStageChanged(request.changeStage.stage);
            return {ack: new AuthdGdm.Responses.Ack()};
        }

        default:
            throw new Error(`Unhandled request type ${request.type}`);
        }
    }

    setForegroundMechanism(mechanism) {
        if (this._selectedAuthMode === mechanism.id)
            return true;
        if (!this._authMechanisms[mechanism.id])
            return true;

        if (this._authenticationStarted) {
            this._pendingEvents.push(
                new AuthdGdm.EventData({
                    type: AuthdGdm.EventType.isAuthenticatedCancelled,
                    isAuthenticatedCancelled: new AuthdGdm.Events.IsAuthenticatedCancelled(),
                }),
                new AuthdGdm.EventData({
                    type: AuthdGdm.EventType.authModeSelected,
                    authModeSelected: new AuthdGdm.Events.AuthModeSelected({
                        authModeId: mechanism.id,
                    }),
                })
            );
            this._authenticationStarted = false;
        }

        return true;
    }

    handleMechanism(mechanism) {
        if (!this._selectedAuthMode || !this._authenticationInProgress)
            return mechanism.role !== Const.CHOICE_LIST_ROLE_NAME;

        if (this._selectedAuthMode !== mechanism.id)
            return true;

        return false;
    }

    _newPasswordConfirmed(newPassword) {
        if (this._pendingNewChallenge === newPassword)
            return true;

        if (!this._pendingNewChallenge?.length) {
            let msg = _('Please, type the new passphrase again');
            if (isEntryPIN(this._uiLayout.entry))
                msg = _('Please, type the new PIN again');
            this.emit('queue-message', msg, MessageType.INFO);
            this._pendingNewChallenge = newPassword;
        } else {
            let msg = _('The provided passphrases do not match, please try again');
            if (isEntryPIN(this._uiLayout.entry))
                msg = _('The provided PIN numbers do not match, please try again');
            this.emit('queue-message', msg, MessageType.ERROR);
            this._pendingNewChallenge = null;
        }

        return false;
    }

    handleAuthSelectionResponse(mechanism, role, response) {
        switch (role) {
        case Const.CHOICE_LIST_ROLE_NAME:
            this._onChoiceSelected(mechanism, response);
            break;

        case Const.PASSWORD_ROLE_NAME:
            if (this._uiLayout.type === UILayoutTypes.NewPassword &&
                !this._newPasswordConfirmed(response.password)) {
                this._showChallenge();
                break;
            }

            this._pendingEvents.push(
                new AuthdGdm.EventData({
                    type: AuthdGdm.EventType.isAuthenticatedRequested,
                    isAuthenticatedRequested: new AuthdGdm.Events.IsAuthenticatedRequested({
                        authenticationData: new Authd.IARequest.AuthenticationData({
                            challenge: response.password,
                        }),
                    }),
                }));
            break;

        case Const.PLAIN_TEXT_ROLE_NAME:
            if (this._uiLayout.type === UILayoutTypes.NewPassword &&
                !this._newPasswordConfirmed(response.text)) {
                this._showChallenge();
                break;
            }

            this._pendingEvents.push(
                new AuthdGdm.EventData({
                    type: AuthdGdm.EventType.isAuthenticatedRequested,
                    isAuthenticatedRequested: new AuthdGdm.Events.IsAuthenticatedRequested({
                        authenticationData: new Authd.IARequest.AuthenticationData({
                            challenge: response.text,
                        }),
                    }),
                }));
            break;

        case Const.WEB_LOGIN_ROLE_NAME:
            this._pendingEvents.push(
                new AuthdGdm.EventData({
                    type: AuthdGdm.EventType.isAuthenticatedRequested,
                    isAuthenticatedRequested: new AuthdGdm.Events.IsAuthenticatedRequested({
                        authenticationData: new Authd.IARequest.AuthenticationData({
                            wait: 'true',
                        }),
                    }),
                }));
            break;
        }


        return true;
    }

    _doStageChange(stage) {
        this._onStageChanged(stage);
        this._requestStageChange(stage);
    }

    _requestStageChange(stage) {
        this._pendingEvents.push(new AuthdGdm.EventData({
            type: AuthdGdm.EventType.stageChanged,
            stageChanged: new AuthdGdm.Events.StageChanged({stage}),
        }));
    }

    _maybeStartBrokerSelection() {
        if (this._stage !== AuthdPam.Stage.brokerSelection)
            return;
        if (!Object.keys(this._brokers).length)
            return;

        this._showChoiceList(AuthMechanismIDs.BrokerSelection,
            _('Select the broker'), this._brokers);
    }

    _maybeStartAuthModeSelection() {
        if (this._stage !== AuthdPam.Stage.authModeSelection)
            return;

        if (!Object.keys(this._authModes).length)
            return;

        if (this._authenticationInProgress || this._authenticationStarted)
            return;

        this._showChoiceList(AuthMechanismIDs.AuthModeSelection,
            _('Select the authentication mode'), this._authModes);
    }

    _showChoiceList(id, prompt, choices) {
        const choiceListMechanism = {
            name: 'Choices list',
            selectable: false,
            role: Const.CHOICE_LIST_ROLE_NAME,
            serviceName: SERVICE_NAME,
            protocol: this.protocolName,
            id,
            prompt,
            choices,
        };

        this.emit('mechanisms-changed', {[id]: choiceListMechanism});
        this.emit('start-mechanism', choiceListMechanism);
    }

    _onChoiceSelected(mechanism, key) {
        switch (mechanism.id) {
        case AuthMechanismIDs.BrokerSelection:
            this._pendingEvents.push(new AuthdGdm.EventData({
                type: AuthdGdm.EventType.brokerSelected,
                brokerSelected: new AuthdGdm.Events.BrokerSelected({
                    brokerId: key,
                }),
            }));
            break;

        case AuthMechanismIDs.AuthModeSelection:
            this._pendingEvents.push(new AuthdGdm.EventData({
                type: AuthdGdm.EventType.authModeSelected,
                authModeSelected: new AuthdGdm.Events.AuthModeSelected({
                    authModeId: key,
                }),
            }));
            break;
        }
    }

    cancelRequested() {
        if (!this._stage ||
            this._stage === AuthdPam.Stage.brokerSelection ||
            this._stage === AuthdPam.Stage.userSelection) {
            return false;
        }

        this._selectedAuthMode = null;
        this._requestStageChange(this._stage - 1);
        return true;
    }

    _onStageChanged(stage) {
        if (this._stage !== stage) {
            this.emit('clear-message-queue');
            this._stage = stage;
        }

        switch (stage) {
        case AuthdPam.Stage.userSelection:
            this._cancelAndReset();
            break;

        case AuthdPam.Stage.brokerSelection:
            this._authenticationInProgress = false;
            this._uiLayout = null;
            this._maybeStartBrokerSelection();
            break;

        case AuthdPam.Stage.authModeSelection:
            this._authenticationInProgress = false;
            this._uiLayout = null;
            this._maybeStartAuthModeSelection();
            break;

        case AuthdPam.Stage.challenge:
            this._maybeStartChallenge();
            break;
        }
    }

    _handleAuthdEvent(event) {
        this.emit('service-request', event);

        switch (event.type) {
        case AuthdGdm.EventType.userSelected:
            break;

        case AuthdGdm.EventType.brokersReceived:
            this._brokers = {};
            event.brokersReceived.brokersInfos.forEach(brokerInfo => {
                this._brokers[brokerInfo.id] = brokerInfo.name;
            });
            this._maybeStartBrokerSelection();

            break;

        case AuthdGdm.EventType.brokerSelected:
            this._selectedBroker = event.brokerSelected.brokerId;
            if (this._stage === AuthdPam.Stage.brokerSelection)
                this.emit('choice-list-selected', this._selectedBroker);

            console.log('Broker selected', this._selectedBroker);
            break;

        case AuthdGdm.EventType.authModesReceived:
            this._authMechanisms = {};
            this._authModes = {};
            event.authModesReceived.authModes.forEach(authMode => {
                // if (Object.values(this._authMechanisms).length)
                //     return;
                this._authModes[authMode.id] = authMode.label;
                this._authMechanisms[authMode.id] = {
                    name: authMode.label,
                    selectable: true,
                    /* FIXME: we can't really define the real role until the mechanism is selected */
                    role: Const.PASSWORD_ROLE_NAME,
                    id: authMode.id,
                    prompt: authMode.label,
                    serviceName: SERVICE_NAME,
                    protocol: this.protocolName,
                };
            });

            // this.emit('mechanisms-changed', this._authMechanisms);
            this._maybeStartAuthModeSelection();
            break;

        case AuthdGdm.EventType.authModeSelected:
            this._selectedAuthMode = event.authModeSelected.authModeId;
            if (this._stage >= AuthdPam.Stage.brokerSelection)
                this._maybeStartChallenge();
            /*  else if (this._stage === AuthdPam.Stage.undefined) {
                    this._showAuthMode();
                } */
            break;

        case AuthdGdm.EventType.uiLayoutReceived:
            this._uiLayout = event.uiLayoutReceived.uiLayout;
            this._maybeStartChallenge();
            break;

        case AuthdGdm.EventType.startAuthentication:
            this._authenticationStarted = true;
            this._pendingNewChallenge = null;
            this._maybeStartChallenge();

            break;

        case AuthdGdm.EventType.authEvent:
            this._authenticationInProgress = false;

            if (!this._authenticationStarted)
                return;
            this._authenticationStarted = false;
            this._handleAuthResponse(event.authEvent.response);
            break;

        default:
            throw new Error(`Unhandled event type ${event.type}`);
        }
    }

    reset() {
        this.cancel();
    }

    cancel() {
        this._stage = undefined;
        this._uiLayout = null;
        this._pendingNewChallenge = null;
        this._selectedAuthMode = null;
        this._authenticationInProgress = false;
        this._authenticationStarted = false;
        this._authMechanisms = {};
        this._authModes = {};
        this.emit('mechanisms-changed', {});
    }

    _maybeStartChallenge() {
        if (!this._selectedAuthMode)
            return;

        if (!this._authenticationStarted)
            return;

        if (this._authenticationInProgress)
            return;

        if (!this._uiLayout)
            return;

        if (!this._authModes[this._selectedAuthMode])
            return;

        this._showChallenge();
    }

    sortMechanisms(mA, mB) {
        if (mA.id === this._selectedAuthMode)
            return -1;
        if (mB.id === this._selectedAuthMode)
            return 1;
        return 0;
    }

    _showChallenge() {
        if (!this._selectedAuthMode)
            throw new Error('No authentication mode selected');
        if (!this._authModes[this._selectedAuthMode])
            throw new Error(`Selected authentication mode '${this._selectedAuthMode}' is not supported`);
        if (!this._authMechanisms[this._selectedAuthMode])
            throw new Error(`Selected authentication mode '${this._selectedAuthMode}' is not supported mechanism`);
        if (!this._uiLayout)
            throw new Error('No ui layouts defined');

        this._authenticationInProgress = true;
        this._stage = AuthdPam.Stage.challenge;

        const hasWait = this._uiLayout.wait === 'true';

        switch (this._uiLayout.type) {
        case UILayoutTypes.Form:
        case UILayoutTypes.NewPassword: {
            const label = this._uiLayout.label;
            let infoMsg;
            let prompt;
            const mechanism = this._authMechanisms[this._selectedAuthMode];
            if (hasWait)
                infoMsg = label;

            if (this._uiLayout.entry?.length) {
                prompt = label;

                if (!prompt?.length) {
                    switch (this._uiLayout.entry) {
                    case EntryTypes.CharsPassword:
                        prompt = _('Password');
                        break;
                    case EntryTypes.Chars:
                        prompt = _('Input value');
                        break;
                    case EntryTypes.DigitsPassword:
                        // FIXME: Add another role for validating them
                        prompt = _('Input numbers');
                        break;
                    case EntryTypes.Digits:
                        // FIXME: Add another role for validating them
                        prompt = _('Input numbers');
                        break;
                    }
                }

                if (!isEntryPassword(this._uiLayout.entry))
                    mechanism.role = Const.PLAIN_TEXT_ROLE_NAME;
            } else {
                // FIXME: We need to add other roles to show wait actions.
                // mechanism.role = Const.PLAIN_TEXT_ROLE_NAME;
                // delete mechanism.role;
                mechanism.role = Const.MESSAGE_ROLE_NAME;
                prompt = infoMsg;
            }

            mechanism.prompt = prompt ?? '';
            this.emit('mechanisms-changed', this._authMechanisms);
            this.emit('start-mechanism', mechanism);

            if (infoMsg?.length && mechanism.prompt !== infoMsg)
                this.emit('queue-message', infoMsg, MessageType.INFO);

            if (!hasWait)
                break;

            this._pendingEvents.push(new AuthdGdm.EventData({
                type: AuthdGdm.EventType.isAuthenticatedRequested,
                isAuthenticatedRequested: new AuthdGdm.Events.IsAuthenticatedRequested({
                    authenticationData: new Authd.IARequest.AuthenticationData({
                        wait: 'true',
                    }),
                }),
            }));
            break;
        }

        case UILayoutTypes.QrCode: {
            const mechanism = this._authMechanisms[this._selectedAuthMode];
            mechanism.role = Const.WEB_LOGIN_ROLE_NAME;
            mechanism.link_prompt = this._uiLayout.label;
            mechanism.init_prompt = _('Use the qr code to log-in');
            mechanism.uri = this._uiLayout.content;

            this.emit('mechanisms-changed', this._authMechanisms);
            this.emit('start-mechanism', mechanism);
            break;
        }

        default:
            throw new Error(`UI Layout ${this._uiLayout.type} is not handled`);
        }
    }

    _handleAuthResponse(response) {
        this._pendingNewChallenge = null;

        if (response.access !== AuthResult.Retry) {
            this._selectedAuthMode = null;
            this._uiLayout = null;
        }

        switch (response.access) {
        case AuthResult.Granted:
            this.emit('verification-complete');
            break;

        case AuthResult.Retry:
        case AuthResult.Denied: {
            if (response?.msg)
                this.emit('queue-message', response.msg, MessageType.ERROR);

            if (response.access === AuthResult.Denied) {
                if (response?.msg?.length) {
                    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                        this._cancelAndReset();
                        return false;
                    });
                } else {
                    this._cancelAndReset();
                }
            } else if (response.access === AuthResult.Retry) {
                this._maybeStartAuthModeSelection();
            }
            break;
        }

        case AuthResult.Cancelled: {
            this.emit('queue-message',
                _('Authentication was cancelled, try again!'), MessageType.ERROR);

            this._doStageChange(AuthdPam.Stage.authModeSelection);
            break;
        }

        case AuthResult.Next: {
            this.emit('clear-message-queue');
            this._authModes = {};
            break;
        }
        }
    }

    _cancelAndReset() {
        this.emit('cancel');
        this.emit('reset');
    }
}
