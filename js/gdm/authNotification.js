// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
/*
 * Copyright 2024 Red Hat, Inc
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program; if not, see <http://www.gnu.org/licenses/>.
 */

import GObject from 'gi://GObject';
import * as Calendar from '../ui/calendar.js';
import * as MessageTray from '../ui/messageTray.js';
import * as Params from '../misc/params.js';

export const AuthNotificationSource = GObject.registerClass({
}, class AuthNotificationSource extends MessageTray.Source {
    constructor(params) {
        params = Params.parse(params, {
            title: _('Login Failed'),
            iconName: 'dialog-password-symbolic',
        });

        super(params);
    }

    createBanner(notification) {
        return new AuthNotificationBanner(notification);
    }
});

const AuthNotificationBanner = GObject.registerClass({
    Signals: {
        'done-displaying': {},
    },
}, class AuthNotificationBanner extends Calendar.NotificationMessage {
    _init(notification) {
        super._init(notification);

        this.can_focus = false;
        this.add_style_class_name('notification-banner');
        this.add_style_class_name('auth-notification-banner');

        this.notification.connectObject('activated', () => {
            // We hide all types of notifications once the user clicks on
            // them because the common outcome of clicking should be the
            // relevant window being brought forward and the user's
            // attention switching to the window.
            this.emit('done-displaying');
        }, this);
    }

    createBanner(notification) {
        return new AuthNotificationBanner(notification);
    }
});
